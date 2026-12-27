/**
 * 1to1OS Business — Supermarket, phase 2a: buying.
 *
 *   - **Who:** the owner and a buyer work for every warehouse and approve
 *     orders and bills. A branch manager orders for their own branch (direct-
 *     order goods are approved on submit); a supervisor sees and receives
 *     their branch's orders. A cashier has no part in buying.
 *   - **Receiving** puts what arrived into the order's warehouse through the
 *     stock ledger, at the ordered cost, with each line's lot and expiry;
 *     what arrived damaged is refused and never stocked. A repeated tap
 *     receives once (client key).
 *   - **Bills** are checked against the order and what arrived. A bill that
 *     does not match waits for the owner or a buyer to approve it with a
 *     note; only a matched or approved bill can be paid.
 *   - Orders, receipts and bills are locked and written in one transaction;
 *     an order's running received and billed totals move under its row lock.
 */

import { Inject, Injectable } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { parseCalendarDate } from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { StockLedgerService } from '../warehouse/stock-ledger.service.js';
import type { LedgerEntry } from '../warehouse/stock-ledger.service.js';

import {
  cancellable,
  closable,
  matchBill,
  outstanding,
  receivable,
  reorderQuantity,
  statusAfterReceipt,
  statusOnSubmit,
} from './buying-rules.js';
import type { Mismatch, Mover, OrderStatus } from './buying-rules.js';
import type {
  ApproveBillDto,
  BillsQueryDto,
  CreateOrderDto,
  EndOrderDto,
  OrdersQueryDto,
  PayBillDto,
  ReceiveDto,
  RecordBillDto,
} from './buying.dto.js';
import { allows, requireAction, resolveBuying } from './supermarket-access.js';
import type { SupermarketAccess } from './supermarket-access.js';
import { lineTotal, money, quantity, quantityProblem } from './supermarket-rules.js';
import { addLot } from './stock-lots.js';

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface BuyingOptions {
  readonly suppliers: readonly { readonly id: string; readonly name: string }[];
  readonly warehouses: readonly {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly branch: string | null;
  }[];
  readonly products: readonly {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
    readonly unit: string;
    readonly cost: string;
    readonly supplier_id: string | null;
    readonly sold_by_weight: boolean;
    readonly order_direct: boolean;
  }[];
  readonly can_approve: boolean;
  readonly can_create: boolean;
  readonly can_receive: boolean;
  readonly can_add_supplier: boolean;
  readonly direct_orders: boolean;
}

export interface ReorderRow {
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly supplier_id: string | null;
  readonly unit_cost: string;
  readonly minimum: string;
  readonly on_hand: string;
  readonly on_order: string;
  readonly suggested: string;
}

export interface OrderPayload {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly supplier: { readonly id: string; readonly name: string };
  readonly warehouse: { readonly id: string; readonly name_ar: string; readonly name_en: string };
  readonly note: string | null;
  readonly expected_on: string | null;
  readonly total: string;
  readonly created_at: string;
  readonly created_by: string;
  readonly submitted_at: string | null;
  readonly approved_at: string | null;
  readonly approved_by: string | null;
  readonly auto_approved: boolean;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly product_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly unit: string;
    readonly sold_by_weight: boolean;
    readonly quantity: string;
    readonly unit_cost: string;
    readonly line_total: string;
    readonly received: string;
    readonly damaged: string;
    readonly billed: string;
    readonly outstanding: string;
  }[];
  readonly receipts: readonly {
    readonly id: string;
    readonly received_at: string;
    readonly received_by: string;
    readonly note: string | null;
    readonly lines: readonly {
      readonly line_id: string;
      readonly quantity: string;
      readonly damaged: string;
      readonly lot_code: string | null;
      readonly expiry_date: string | null;
    }[];
  }[];
  readonly bills: readonly {
    readonly id: string;
    readonly reference: string;
    readonly status: string;
    readonly total: string;
  }[];
}

export interface BillPayload {
  readonly id: string;
  readonly reference: string;
  readonly bill_date: string;
  readonly status: 'matched' | 'needs_review' | 'approved' | 'paid' | 'cancelled';
  readonly total: string;
  readonly order: { readonly id: string; readonly number: number };
  readonly supplier: { readonly id: string; readonly name: string };
  readonly mismatches: readonly (Mismatch & { readonly product: string })[];
  readonly lines: readonly {
    readonly line_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly quantity: string;
    readonly unit_price: string;
    readonly line_total: string;
  }[];
  readonly approve_note: string | null;
  readonly approved_at: string | null;
  readonly paid_at: string | null;
  readonly payment_method: string | null;
  readonly payment_reference: string | null;
  readonly created_at: string;
}

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

const PERSON = {
  select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
} as const;

function personName(user: {
  email: string;
  employee: { firstName: string; lastName: string } | null;
}): string {
  return user.employee ? `${user.employee.firstName} ${user.employee.lastName}`.trim() : user.email;
}

function day(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function dateOf(value: string, field: string): Date {
  if (!parseCalendarDate(value)) throw fieldError({ [field]: ['invalid'] });
  return new Date(`${value}T00:00:00.000Z`);
}

const ORDER_INCLUDE = {
  supplier: { select: { id: true, name: true } },
  warehouse: { select: { id: true, nameAr: true, nameEn: true } },
  creator: PERSON,
  lines: {
    orderBy: { sortOrder: 'asc' },
    include: {
      product: { select: { nameAr: true, nameEn: true, unit: true, soldByWeight: true } },
    },
  },
  receipts: {
    orderBy: { receivedAt: 'asc' },
    include: { receiver: PERSON, lines: true },
  },
  bills: {
    select: { id: true, reference: true, status: true, total: true },
    orderBy: { createdAt: 'asc' },
  },
} as const satisfies Prisma.PurchaseOrderInclude;
type OrderRow = Prisma.PurchaseOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

function orderPayload(row: OrderRow, approver: string | null): OrderPayload {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    supplier: row.supplier,
    warehouse: {
      id: row.warehouse.id,
      name_ar: row.warehouse.nameAr,
      name_en: row.warehouse.nameEn,
    },
    note: row.note,
    expected_on: day(row.expectedOn),
    total: money(row.total).toString(),
    created_at: row.createdAt.toISOString(),
    created_by: personName(row.creator),
    submitted_at: row.submittedAt?.toISOString() ?? null,
    approved_at: row.approvedAt?.toISOString() ?? null,
    approved_by: approver,
    auto_approved: row.autoApproved,
    ended_at: row.endedAt?.toISOString() ?? null,
    end_reason: row.endReason,
    lines: row.lines.map((l) => {
      const ordered = quantity(l.quantity);
      const received = quantity(l.receivedQuantity);
      const damaged = quantity(l.damagedQuantity);
      return {
        id: l.id,
        product_id: l.productId,
        name_ar: l.product.nameAr,
        name_en: l.product.nameEn,
        unit: l.product.unit,
        sold_by_weight: l.product.soldByWeight,
        quantity: ordered.toString(),
        unit_cost: money(l.unitCost).toString(),
        line_total: lineTotal(ordered, money(l.unitCost)).toString(),
        received: received.toString(),
        damaged: damaged.toString(),
        billed: quantity(l.billedQuantity).toString(),
        outstanding: outstanding({ quantity: ordered, received, damaged }).toString(),
      };
    }),
    receipts: row.receipts.map((r) => ({
      id: r.id,
      received_at: r.receivedAt.toISOString(),
      received_by: personName(r.receiver),
      note: r.note,
      lines: r.lines.map((l) => ({
        line_id: l.orderLineId,
        quantity: quantity(l.quantity).toString(),
        damaged: quantity(l.damaged).toString(),
        lot_code: l.lotCode,
        expiry_date: day(l.expiryDate),
      })),
    })),
    bills: row.bills.map((b) => ({
      id: b.id,
      reference: b.reference,
      status: b.status,
      total: money(b.total).toString(),
    })),
  };
}

const BILL_INCLUDE = {
  order: { select: { id: true, number: true } },
  supplier: { select: { id: true, name: true } },
  lines: {
    include: { orderLine: { include: { product: { select: { nameAr: true, nameEn: true } } } } },
  },
} as const satisfies Prisma.SupplierBillInclude;
type BillRow = Prisma.SupplierBillGetPayload<{ include: typeof BILL_INCLUDE }>;

function billPayload(row: BillRow, locale: string): BillPayload {
  const names = new Map(
    row.lines.map((l) => [
      l.orderLineId,
      locale === 'ar' ? l.orderLine.product.nameAr : l.orderLine.product.nameEn,
    ]),
  );
  const mismatches = (Array.isArray(row.mismatches) ? row.mismatches : []) as unknown as Mismatch[];
  return {
    id: row.id,
    reference: row.reference,
    bill_date: day(row.billDate) ?? '',
    status: row.status,
    total: money(row.total).toString(),
    order: row.order,
    supplier: row.supplier,
    mismatches: mismatches.map((m) => ({ ...m, product: names.get(m.line_id) ?? '' })),
    lines: row.lines.map((l) => ({
      line_id: l.orderLineId,
      name_ar: l.orderLine.product.nameAr,
      name_en: l.orderLine.product.nameEn,
      quantity: quantity(l.quantity).toString(),
      unit_price: money(l.unitPrice).toString(),
      line_total: money(l.lineTotal).toString(),
    })),
    approve_note: row.approveNote,
    approved_at: row.approvedAt?.toISOString() ?? null,
    paid_at: row.paidAt?.toISOString() ?? null,
    payment_method: row.paymentMethod,
    payment_reference: row.paymentReference,
    created_at: row.createdAt.toISOString(),
  };
}

function badState(): AppException {
  return new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** The only warehouse a branch role works with; null for the owner and a buyer (all of them). */
export async function scopeOf(
  tx: TenantClient,
  access: SupermarketAccess,
): Promise<string | null | 'none'> {
  if (access.owner || access.role === 'buyer') return null;
  if (!access.branchId) return 'none';
  const branch = await tx.restaurantBranch.findFirst({
    where: { id: access.branchId },
    select: { warehouseId: true },
  });
  return branch?.warehouseId ?? 'none';
}

export function inScope(scope: string | null | 'none', warehouseId: string): boolean {
  return scope === null || scope === warehouseId;
}

function moverOf(access: SupermarketAccess): Mover {
  if (access.owner) return 'owner';
  return access.role === 'buyer' ? 'buyer' : 'branch_manager';
}

@Injectable()
export class BuyingService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // What the buying screens need
  // -------------------------------------------------------------------------

  options(ctx: AuthContext): Promise<BuyingOptions> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.view');
      const scope = await scopeOf(tx, access);
      const suppliers = await tx.supplier.findMany({
        where: { deletedAt: null, status: 'active' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      });
      const warehouses = await tx.warehouse.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          ...(scope === null
            ? {}
            : { id: scope === 'none' ? '00000000-0000-0000-0000-000000000000' : scope }),
        },
        orderBy: { nameEn: 'asc' },
        select: {
          id: true,
          nameAr: true,
          nameEn: true,
          restaurantBranches: { select: { name: true }, take: 1 },
        },
      });
      const products = await tx.product.findMany({
        where: { deletedAt: null, status: 'active', isStyle: false },
        orderBy: { nameEn: 'asc' },
        select: {
          id: true,
          nameAr: true,
          nameEn: true,
          sku: true,
          unit: true,
          costPrice: true,
          supplierId: true,
          soldByWeight: true,
          orderDirect: true,
        },
      });
      return {
        suppliers,
        warehouses: warehouses.map((w) => ({
          id: w.id,
          name_ar: w.nameAr,
          name_en: w.nameEn,
          branch: w.restaurantBranches[0]?.name ?? null,
        })),
        products: products.map((p) => ({
          id: p.id,
          name_ar: p.nameAr,
          name_en: p.nameEn,
          sku: p.sku,
          unit: p.unit,
          cost: money(p.costPrice).toString(),
          supplier_id: p.supplierId,
          sold_by_weight: p.soldByWeight,
          order_direct: p.orderDirect,
        })),
        can_approve: allows(access, 'buy.approve'),
        can_create: allows(access, 'buy.create'),
        can_receive: allows(access, 'receive'),
        // Suppliers are kept in the catalogue; the owner adds one from here.
        can_add_supplier: access.owner,
        // Branch managers ordering without approval: a store's way, not a restaurant's.
        direct_orders: access.activity !== null,
      };
    });
  }

  /** Products below their minimum in a warehouse, with what to order (less what is on order). */
  reorder(ctx: AuthContext, warehouseId: string): Promise<ReorderRow[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.create');
      if (!inScope(await scopeOf(tx, access), warehouseId)) throw notFound();
      const products = await tx.product.findMany({
        where: { deletedAt: null, status: 'active', isStyle: false, minStock: { gt: 0 } },
        select: {
          id: true,
          nameAr: true,
          nameEn: true,
          unit: true,
          minStock: true,
          costPrice: true,
          supplierId: true,
          soldByWeight: true,
          stock: { where: { warehouseId }, select: { quantity: true } },
        },
      });
      const open = await tx.purchaseOrderLine.findMany({
        where: {
          order: { warehouseId, status: { in: ['submitted', 'approved', 'partially_received'] } },
        },
        select: { productId: true, quantity: true, receivedQuantity: true, damagedQuantity: true },
      });
      const onOrder = new Map<string, Decimal>();
      for (const l of open) {
        const left = outstanding({
          quantity: quantity(l.quantity),
          received: quantity(l.receivedQuantity),
          damaged: quantity(l.damagedQuantity),
        });
        onOrder.set(l.productId, (onOrder.get(l.productId) ?? quantity('0')).add(left));
      }
      const rows: ReorderRow[] = [];
      for (const p of products) {
        const onHand = p.stock[0] ? quantity(p.stock[0].quantity) : quantity('0');
        const coming = onOrder.get(p.id) ?? quantity('0');
        const suggested = reorderQuantity({
          minimum: quantity(p.minStock),
          onHand,
          onOrder: coming,
          soldByWeight: p.soldByWeight,
        });
        if (!suggested) continue;
        rows.push({
          product_id: p.id,
          name_ar: p.nameAr,
          name_en: p.nameEn,
          unit: p.unit,
          supplier_id: p.supplierId,
          unit_cost: money(p.costPrice).toString(),
          minimum: quantity(p.minStock).toString(),
          on_hand: onHand.toString(),
          on_order: coming.toString(),
          suggested: suggested.toString(),
        });
      }
      return rows.sort((a, b) => a.name_en.localeCompare(b.name_en));
    });
  }

  // -------------------------------------------------------------------------
  // Purchase orders
  // -------------------------------------------------------------------------

  listOrders(ctx: AuthContext, query: OrdersQueryDto): Promise<OrderPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.view');
      const scope = await scopeOf(tx, access);
      if (scope === 'none') return [];
      const rows = await tx.purchaseOrder.findMany({
        where: {
          ...(query.status ? { status: query.status } : {}),
          ...(scope !== null
            ? { warehouseId: scope }
            : query.warehouse_id
              ? { warehouseId: query.warehouse_id }
              : {}),
        },
        orderBy: { number: 'desc' },
        take: 100,
        include: ORDER_INCLUDE,
      });
      const approvers = await this.names(
        tx,
        rows.map((r) => r.approvedBy),
      );
      return rows.map((r) =>
        orderPayload(r, r.approvedBy ? (approvers.get(r.approvedBy) ?? null) : null),
      );
    });
  }

  getOrder(ctx: AuthContext, id: string): Promise<OrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.view');
      return this.loadOrder(tx, access, id);
    });
  }

  private async loadOrder(
    tx: TenantClient,
    access: SupermarketAccess,
    id: string,
  ): Promise<OrderPayload> {
    const row = await tx.purchaseOrder.findFirst({ where: { id }, include: ORDER_INCLUDE });
    if (!row || !inScope(await scopeOf(tx, access), row.warehouseId)) throw notFound();
    const approvers = await this.names(tx, [row.approvedBy]);
    return orderPayload(row, row.approvedBy ? (approvers.get(row.approvedBy) ?? null) : null);
  }

  private async names(
    tx: TenantClient,
    ids: readonly (string | null)[],
  ): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
    if (wanted.length === 0) return new Map();
    const users = await tx.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
    });
    return new Map(users.map((u) => [u.id, personName(u)]));
  }

  async createOrder(
    ctx: AuthContext,
    dto: CreateOrderDto,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    const id = await this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.create');
      const scope = await scopeOf(tx, access);
      if (!inScope(scope, dto.warehouse_id)) throw fieldError({ warehouse_id: ['not_found'] });
      const warehouse = await tx.warehouse.findFirst({
        where: { id: dto.warehouse_id, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!warehouse) throw fieldError({ warehouse_id: ['not_found'] });
      const supplier = await tx.supplier.findFirst({
        where: { id: dto.supplier_id, deletedAt: null, status: 'active' },
        select: { id: true },
      });
      if (!supplier) throw fieldError({ supplier_id: ['not_found'] });
      const ids = dto.lines.map((l) => l.product_id);
      if (new Set(ids).size !== ids.length) throw fieldError({ lines: ['duplicate'] });
      const products = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null, status: 'active', isStyle: false },
        select: { id: true, costPrice: true, soldByWeight: true, orderDirect: true },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      const lines = dto.lines.map((line, index) => {
        const product = byId.get(line.product_id);
        if (!product) throw fieldError({ [`lines.${String(index)}.product_id`]: ['not_found'] });
        const q = quantity(line.quantity);
        const problem = quantityProblem(q, product.soldByWeight);
        if (problem) throw fieldError({ [`lines.${String(index)}.quantity`]: [problem] });
        const unitCost =
          line.unit_cost === undefined ? money(product.costPrice) : money(line.unit_cost);
        return { productId: product.id, quantity: q, unitCost, direct: product.orderDirect };
      });
      const total = Decimal.sum(
        lines.map((l) => lineTotal(l.quantity, l.unitCost)),
        2,
      );
      // Order numbers count up per company; the lock keeps two at once apart.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`purchase_order:${ctx.companyId}`}))`;
      const last = await tx.purchaseOrder.aggregate({ _max: { number: true } });
      const number = (last._max.number ?? 0) + 1;
      const orderId = generateId();
      const now = new Date();
      const submitted = dto.submit
        ? statusOnSubmit({
            mover: moverOf(access),
            ownBranch: scope !== null && scope === dto.warehouse_id,
            allDirect: lines.every((l) => l.direct),
          })
        : null;
      await tx.purchaseOrder.create({
        data: {
          id: orderId,
          companyId: ctx.companyId,
          number,
          supplierId: supplier.id,
          warehouseId: warehouse.id,
          status: submitted ?? 'draft',
          note: dto.note?.trim() || null,
          expectedOn: dto.expected_on ? dateOf(dto.expected_on, 'expected_on') : null,
          total: total.toString(),
          createdBy: ctx.userId,
          ...(submitted ? { submittedAt: now } : {}),
          ...(submitted === 'approved'
            ? {
                approvedAt: now,
                approvedBy: ctx.userId,
                autoApproved: moverOf(access) === 'branch_manager',
              }
            : {}),
        },
      });
      await tx.purchaseOrderLine.createMany({
        data: lines.map((l, index) => ({
          id: generateId(),
          companyId: ctx.companyId,
          orderId,
          productId: l.productId,
          quantity: l.quantity.toString(),
          unitCost: l.unitCost.toString(),
          sortOrder: index,
        })),
      });
      await this.record(tx, ctx, origin, 'PURCHASE_ORDER_CREATED', orderId, {
        number,
        supplier_id: supplier.id,
        warehouse_id: warehouse.id,
        total: total.toString(),
        status: submitted ?? 'draft',
      });
      return orderId;
    });
    return this.getOrder(ctx, id);
  }

  async submitOrder(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<OrderPayload> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.create');
      const order = await this.lockOrder(tx, access, id);
      if (order.status !== 'draft') throw badState();
      const scope = await scopeOf(tx, access);
      const lines = await tx.purchaseOrderLine.findMany({
        where: { orderId: id },
        select: { product: { select: { orderDirect: true } } },
      });
      const status = statusOnSubmit({
        mover: moverOf(access),
        ownBranch: scope !== null && scope === order.warehouseId,
        allDirect: lines.every((l) => l.product.orderDirect),
      });
      const now = new Date();
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          status,
          submittedAt: now,
          ...(status === 'approved'
            ? {
                approvedAt: now,
                approvedBy: ctx.userId,
                autoApproved: moverOf(access) === 'branch_manager',
              }
            : {}),
        },
      });
      await this.record(tx, ctx, origin, 'PURCHASE_ORDER_SUBMITTED', id, { status });
    });
    return this.getOrder(ctx, id);
  }

  async approveOrder(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<OrderPayload> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.approve');
      const order = await this.lockOrder(tx, access, id);
      if (order.status !== 'submitted') throw badState();
      await tx.purchaseOrder.update({
        where: { id },
        data: { status: 'approved', approvedAt: new Date(), approvedBy: ctx.userId },
      });
      await this.record(tx, ctx, origin, 'PURCHASE_ORDER_APPROVED', id, {});
    });
    return this.getOrder(ctx, id);
  }

  /** Cancel (nothing has arrived) or close (stop waiting for the rest). */
  async endOrder(
    ctx: AuthContext,
    id: string,
    how: 'cancel' | 'close',
    dto: EndOrderDto,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveBuying(tx, ctx);
      requireAction(access, 'buy.create');
      const order = await this.lockOrder(tx, access, id);
      const lines = await tx.purchaseOrderLine.findMany({
        where: { orderId: id },
        select: { receivedQuantity: true, damagedQuantity: true },
      });
      const arrived = lines.some(
        (l) =>
          quantity(l.receivedQuantity).isPositive() || quantity(l.damagedQuantity).isPositive(),
      );
      const allowed =
        how === 'cancel' ? cancellable(order.status, arrived) : closable(order.status);
      if (!allowed) throw badState();
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          status: how === 'cancel' ? 'cancelled' : 'closed',
          endedAt: new Date(),
          endedBy: ctx.userId,
          endReason: dto.reason,
        },
      });
      await this.record(tx, ctx, origin, 'PURCHASE_ORDER_ENDED', id, { how, reason: dto.reason });
    });
    return this.getOrder(ctx, id);
  }

  private async lockOrder(
    tx: TenantClient,
    access: SupermarketAccess,
    id: string,
  ): Promise<{ status: OrderStatus; warehouseId: string; supplierId: string; number: number }> {
    await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.purchaseOrder.findFirst({
      where: { id },
      select: { status: true, warehouseId: true, supplierId: true, number: true },
    });
    if (!order || !inScope(await scopeOf(tx, access), order.warehouseId)) throw notFound();
    return order;
  }

  // -------------------------------------------------------------------------
  // Receiving
  // -------------------------------------------------------------------------

  async receive(
    ctx: AuthContext,
    id: string,
    dto: ReceiveDto,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    try {
      await this.tenant(ctx, async (tx) => {
        const access = await resolveBuying(tx, ctx);
        requireAction(access, 'receive');
        const seen = await tx.goodsReceipt.findFirst({
          where: { clientKey: dto.client_key },
          select: { orderId: true },
        });
        if (seen) {
          if (seen.orderId !== id) throw fieldError({ client_key: ['already_taken'] });
          return;
        }
        const order = await this.lockOrder(tx, access, id);
        if (!receivable(order.status)) throw badState();
        const lines = await tx.purchaseOrderLine.findMany({
          where: { orderId: id },
          include: { product: { select: { soldByWeight: true } } },
        });
        const byId = new Map(lines.map((l) => [l.id, l]));
        const seenLines = new Set<string>();
        const arriving = dto.lines.map((r, index) => {
          const line = byId.get(r.line_id);
          if (!line || seenLines.has(r.line_id))
            throw fieldError({ [`lines.${String(index)}.line_id`]: ['not_found'] });
          seenLines.add(r.line_id);
          const accepted = quantity(r.quantity);
          const damaged = quantity(r.damaged ?? '0');
          const total = accepted.add(damaged);
          if (!total.isPositive())
            throw fieldError({ [`lines.${String(index)}.quantity`]: ['invalid'] });
          for (const [field, value] of [
            ['quantity', accepted],
            ['damaged', damaged],
          ] as const) {
            if (value.isPositive() && quantityProblem(value, line.product.soldByWeight) === 'whole')
              throw fieldError({ [`lines.${String(index)}.${field}`]: ['whole'] });
          }
          const left = outstanding({
            quantity: quantity(line.quantity),
            received: quantity(line.receivedQuantity),
            damaged: quantity(line.damagedQuantity),
          });
          if (total.compare(left) > 0)
            throw fieldError({ [`lines.${String(index)}.quantity`]: ['too_large'] });
          return {
            line,
            accepted,
            damaged,
            lotCode: r.lot_code?.trim() || null,
            expiry: r.expiry_date
              ? dateOf(r.expiry_date, `lines.${String(index)}.expiry_date`)
              : null,
          };
        });

        const receiptId = generateId();
        await tx.goodsReceipt.create({
          data: {
            id: receiptId,
            companyId: ctx.companyId,
            orderId: id,
            warehouseId: order.warehouseId,
            note: dto.note?.trim() || null,
            clientKey: dto.client_key,
            receivedBy: ctx.userId,
          },
        });
        const lineIds = arriving.map(() => generateId());
        await tx.goodsReceiptLine.createMany({
          data: arriving.map((a, index) => ({
            id: lineIds[index] as string,
            companyId: ctx.companyId,
            receiptId,
            orderLineId: a.line.id,
            productId: a.line.productId,
            quantity: a.accepted.toString(),
            damaged: a.damaged.toString(),
            unitCost: money(a.line.unitCost).toString(),
            lotCode: a.lotCode,
            expiryDate: a.expiry,
          })),
        });

        // Into stock, at the ordered cost, through the ledger.
        const entries: LedgerEntry[] = arriving
          .filter((a) => a.accepted.isPositive())
          .map((a) => ({
            productId: a.line.productId,
            warehouseId: order.warehouseId,
            type: 'purchase',
            quantity: a.accepted,
            unitCost: money(a.line.unitCost),
            referenceType: 'goods_receipt',
            referenceId: receiptId,
            reason: `PO ${String(order.number)}`,
          }));
        if (entries.length > 0) {
          await this.ledger.lockProducts(
            tx,
            entries.map((e) => e.productId),
          );
          const locked = await this.ledger.lock(
            tx,
            ctx.companyId,
            entries.map((e) => ({ productId: e.productId, warehouseId: e.warehouseId })),
          );
          await this.ledger.post(tx, ctx.companyId, ctx.userId, locked, entries, new Date());
        }
        // What arrived with an expiry date is a lot: it sells first expiry, first out.
        for (const [index, a] of arriving.entries()) {
          if (!a.expiry || !a.accepted.isPositive()) continue;
          await addLot(tx, ctx.companyId, ctx.userId, {
            productId: a.line.productId,
            warehouseId: order.warehouseId,
            lotCode: a.lotCode,
            expiryDate: a.expiry,
            quantity: a.accepted,
            unitCost: money(a.line.unitCost),
            receiptLineId: lineIds[index] ?? null,
          });
        }

        const after = new Map<string, { received: Decimal; damaged: Decimal }>();
        for (const a of arriving) {
          const received = quantity(a.line.receivedQuantity).add(a.accepted);
          const damaged = quantity(a.line.damagedQuantity).add(a.damaged);
          after.set(a.line.id, { received, damaged });
          await tx.purchaseOrderLine.update({
            where: { id: a.line.id },
            data: { receivedQuantity: received.toString(), damagedQuantity: damaged.toString() },
          });
        }
        const status = statusAfterReceipt(
          lines.map((l) => ({
            quantity: quantity(l.quantity),
            received: after.get(l.id)?.received ?? quantity(l.receivedQuantity),
            damaged: after.get(l.id)?.damaged ?? quantity(l.damagedQuantity),
          })),
        );
        await tx.purchaseOrder.update({ where: { id }, data: { status } });
        await this.record(tx, ctx, origin, 'GOODS_RECEIVED', id, {
          receipt_id: receiptId,
          lines: arriving.length,
          damaged: arriving.filter((a) => a.damaged.isPositive()).length,
          status,
        });
      });
    } catch (error) {
      // The same delivery sent twice at once: the second insert hits the key.
      if (!isUniqueViolation(error)) throw error;
    }
    return this.getOrder(ctx, id);
  }

  // -------------------------------------------------------------------------
  // Supplier bills
  // -------------------------------------------------------------------------

  async recordBill(
    ctx: AuthContext,
    id: string,
    dto: RecordBillDto,
    origin: RequestOrigin,
    locale: string,
  ): Promise<BillPayload> {
    let billId: string;
    try {
      billId = await this.tenant(ctx, async (tx) => {
        const access = await resolveBuying(tx, ctx);
        requireAction(access, 'buy.approve');
        const order = await this.lockOrder(tx, access, id);
        if (
          order.status === 'draft' ||
          order.status === 'submitted' ||
          order.status === 'cancelled'
        )
          throw badState();
        const lines = await tx.purchaseOrderLine.findMany({
          where: { orderId: id },
          include: { product: { select: { soldByWeight: true } } },
        });
        const byId = new Map(lines.map((l) => [l.id, l]));
        const seen = new Set<string>();
        const billed = dto.lines.map((b, index) => {
          const line = byId.get(b.line_id);
          if (!line || seen.has(b.line_id))
            throw fieldError({ [`lines.${String(index)}.line_id`]: ['not_found'] });
          seen.add(b.line_id);
          const q = quantity(b.quantity);
          const problem = quantityProblem(q, line.product.soldByWeight);
          if (problem) throw fieldError({ [`lines.${String(index)}.quantity`]: [problem] });
          return {
            line,
            input: {
              lineId: line.id,
              quantity: q,
              unitPrice: money(b.unit_price),
              orderedPrice: money(line.unitCost),
              received: quantity(line.receivedQuantity),
              billedBefore: quantity(line.billedQuantity),
            },
          };
        });
        const match = matchBill(billed.map((b) => b.input));
        const newId = generateId();
        await tx.supplierBill.create({
          data: {
            id: newId,
            companyId: ctx.companyId,
            orderId: id,
            supplierId: order.supplierId,
            reference: dto.reference,
            billDate: dateOf(dto.bill_date, 'bill_date'),
            total: match.total.toString(),
            status: match.status,
            mismatches: match.mismatches as unknown as Prisma.InputJsonValue,
            createdBy: ctx.userId,
          },
        });
        await tx.supplierBillLine.createMany({
          data: billed.map((b) => ({
            id: generateId(),
            companyId: ctx.companyId,
            billId: newId,
            orderLineId: b.line.id,
            quantity: b.input.quantity.toString(),
            unitPrice: b.input.unitPrice.toString(),
            lineTotal: lineTotal(b.input.quantity, b.input.unitPrice).toString(),
          })),
        });
        for (const b of billed) {
          await tx.purchaseOrderLine.update({
            where: { id: b.line.id },
            data: { billedQuantity: b.input.billedBefore.add(b.input.quantity).toString() },
          });
        }
        await this.recordBillAudit(tx, ctx, origin, 'SUPPLIER_BILL_RECORDED', newId, {
          order_id: id,
          reference: dto.reference,
          total: match.total.toString(),
          status: match.status,
          mismatches: match.mismatches.length,
        });
        return newId;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ reference: ['already_taken'] });
      throw error;
    }
    return this.getBill(ctx, billId, locale);
  }

  listBills(ctx: AuthContext, query: BillsQueryDto, locale: string): Promise<BillPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireAction(await resolveBuying(tx, ctx), 'buy.approve');
      const rows = await tx.supplierBill.findMany({
        where: query.status ? { status: query.status } : {},
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: BILL_INCLUDE,
      });
      return rows.map((r) => billPayload(r, locale));
    });
  }

  getBill(ctx: AuthContext, id: string, locale: string): Promise<BillPayload> {
    return this.tenant(ctx, async (tx) => {
      requireAction(await resolveBuying(tx, ctx), 'buy.approve');
      const row = await tx.supplierBill.findFirst({ where: { id }, include: BILL_INCLUDE });
      if (!row) throw notFound();
      return billPayload(row, locale);
    });
  }

  /** A bill that did not match is accepted with a note saying why. */
  async approveBill(
    ctx: AuthContext,
    id: string,
    dto: ApproveBillDto,
    origin: RequestOrigin,
    locale: string,
  ): Promise<BillPayload> {
    await this.tenant(ctx, async (tx) => {
      requireAction(await resolveBuying(tx, ctx), 'buy.approve');
      await tx.$executeRaw`SELECT 1 FROM supplier_bills WHERE id = ${id}::uuid FOR UPDATE`;
      const bill = await tx.supplierBill.findFirst({ where: { id }, select: { status: true } });
      if (!bill) throw notFound();
      if (bill.status !== 'needs_review') throw badState();
      await tx.supplierBill.update({
        where: { id },
        data: {
          status: 'approved',
          approvedBy: ctx.userId,
          approvedAt: new Date(),
          approveNote: dto.note,
        },
      });
      await this.recordBillAudit(tx, ctx, origin, 'SUPPLIER_BILL_APPROVED', id, { note: dto.note });
    });
    return this.getBill(ctx, id, locale);
  }

  /** Only a matched or approved bill is paid. */
  async payBill(
    ctx: AuthContext,
    id: string,
    dto: PayBillDto,
    origin: RequestOrigin,
    locale: string,
  ): Promise<BillPayload> {
    await this.tenant(ctx, async (tx) => {
      requireAction(await resolveBuying(tx, ctx), 'buy.approve');
      await tx.$executeRaw`SELECT 1 FROM supplier_bills WHERE id = ${id}::uuid FOR UPDATE`;
      const bill = await tx.supplierBill.findFirst({
        where: { id },
        select: { status: true, total: true },
      });
      if (!bill) throw notFound();
      if (bill.status !== 'matched' && bill.status !== 'approved') throw badState();
      await tx.supplierBill.update({
        where: { id },
        data: {
          status: 'paid',
          paidAt: new Date(),
          paidBy: ctx.userId,
          paymentMethod: dto.method,
          paymentReference: dto.reference?.trim() || null,
        },
      });
      await this.recordBillAudit(tx, ctx, origin, 'SUPPLIER_BILL_PAID', id, {
        total: money(bill.total).toString(),
        method: dto.method,
      });
    });
    return this.getBill(ctx, id, locale);
  }

  // -------------------------------------------------------------------------

  private async record(
    tx: TenantClient,
    ctx: AuthContext,
    origin: RequestOrigin,
    action:
      | 'PURCHASE_ORDER_CREATED'
      | 'PURCHASE_ORDER_SUBMITTED'
      | 'PURCHASE_ORDER_APPROVED'
      | 'PURCHASE_ORDER_ENDED'
      | 'GOODS_RECEIVED',
    id: string,
    newValues: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action,
      entityType: 'purchase_order',
      entityId: id,
      newValues,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    });
  }

  private async recordBillAudit(
    tx: TenantClient,
    ctx: AuthContext,
    origin: RequestOrigin,
    action: 'SUPPLIER_BILL_RECORDED' | 'SUPPLIER_BILL_APPROVED' | 'SUPPLIER_BILL_PAID',
    id: string,
    newValues: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action,
      entityType: 'supplier_bill',
      entityId: id,
      newValues,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    });
  }
}
