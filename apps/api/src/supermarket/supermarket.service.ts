/**
 * 1to1OS Business — Supermarket, phase 1: the till.
 *
 *   - **The sales base is shared** with restaurants: branches, the team,
 *     payment methods, reasons and cashier shifts are the restaurant's
 *     tables, set up through /restaurant by the owner. A shift's drawer
 *     counts both kinds of money (see `shiftPayload`).
 *   - **A sale** is priced on the server from the product (shelf prices
 *     include VAT), paid in full at once (cash, card, other, or split), and
 *     takes its products out of the branch's warehouse through the stock
 *     ledger — all in one transaction, with a per-basket key so a repeated
 *     tap never sells twice.
 *   - **Approvals:** a cashier changing a price, voiding a sale, taking a
 *     return or closing a drawer that does not match needs a supervisor (or
 *     the owner) to type their PIN at the till. Failed PINs are counted, and
 *     a PIN is locked for a while after five.
 *   - **Nothing is rewritten:** a void marks the sale and gives the money
 *     back as negative rows and the stock back as return movements; a
 *     return is its own document against the sale.
 */

import { Inject, Injectable } from '@nestjs/common';
import { hashPassword, verifyPassword } from '@ufuq/auth';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';
import type { Redis } from 'ioredis';

import { instantAt, parseCalendarDate } from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import { REDIS_CLIENT } from '../common/redis.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { ensureCashMethod, SHIFT_INCLUDE, shiftPayload } from '../restaurant/payments.service.js';
import type { ShiftPayload } from '../restaurant/payments.service.js';
import type { PaymentKind } from '../restaurant/payment-rules.js';
import { resolveReason } from '../restaurant/reasons.js';
import { OWNER_ROLES } from '../restaurant/restaurant-rules.js';
import { StockLedgerService } from '../warehouse/stock-ledger.service.js';
import type { LedgerEntry } from '../warehouse/stock-ledger.service.js';

import {
  actionsOf,
  allows,
  branchFor,
  requireAction,
  requireOwner,
  resolveSupermarket,
} from './supermarket-access.js';
import type { SupermarketAccess } from './supermarket-access.js';
import type {
  ApprovalDto,
  CashMoveDto,
  CloseTillDto,
  CreateSaleDto,
  DayQueryDto,
  OpenTillDto,
  ReturnSaleDto,
  SalesQueryDto,
  SetPinDto,
  ShiftsQueryDto,
  UpdateProductDto,
  VoidSaleDto,
} from './supermarket.dto.js';
import { issueEtaReceipt, loadPromotions, lockedBalance, ruleOf } from './commerce.js';
import { bestPromotion, creditProblem, promotionRuns } from './customer-rules.js';
import { labelWeight, parseScaleLabel } from './fresh-rules.js';
import type { PriceSource } from './fresh-rules.js';
import { putBackForSale, takeForSale } from './stock-lots.js';
import { loadStorePrices, pricesAt } from './store-prices.js';
import {
  basketTotals,
  change,
  lineCharge,
  lineTotal,
  money,
  quantity,
  quantityProblem,
  refundFor,
  refundMethodProblem,
  returnable,
  tenderProblem,
  vatIncluded,
} from './supermarket-rules.js';
import type { SupermarketAction, SupermarketRole, Tender } from './supermarket-rules.js';

/** After this many wrong PINs a PIN is locked for PIN_LOCK_SECONDS. */
const PIN_ATTEMPTS = 5;
const PIN_LOCK_SECONDS = 15 * 60;

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface TillBranch {
  readonly id: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly tax_rate: string;
  readonly warehouse_id: string | null;
}

export interface SupermarketMePayload {
  readonly enabled: boolean;
  /** supermarket, retail, clothing or perfume; null when the company is not a store. */
  readonly activity: string | null;
  readonly owner: boolean;
  readonly role: SupermarketRole | null;
  readonly user_id: string;
  readonly branch: TillBranch | null;
  readonly branches: readonly TillBranch[];
  readonly actions: readonly SupermarketAction[];
  readonly currency: string;
  readonly time_zone: string;
  /** Phase 2b: the first two digits of a weighed label's barcode. */
  readonly scale_prefix: string;
  readonly expiry_warning_days: number;
  readonly has_pin: boolean;
  readonly methods: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    /** "On account": the customer pays later (needs a customer with a credit limit). */
    readonly on_account: boolean;
  }[];
  readonly refund_reasons: readonly { readonly id: string; readonly name: string }[];
  /** Who can approve at a till: supervisors of a branch (with its id) and the owner (null). */
  readonly approvers: readonly {
    readonly user_id: string;
    readonly name: string;
    readonly branch_id: string | null;
  }[];
}

export interface CatalogueProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  /** What it sells at in the till's branch now. */
  readonly price: string;
  /** The product's own price. */
  readonly base_price: string;
  readonly price_source: PriceSource;
  readonly sold_by_weight: boolean;
  readonly order_direct: boolean;
  readonly scale_code: string | null;
  readonly barcodes: readonly { readonly code: string; readonly pack_quantity: string }[];
  /** A size and colour of a style: the till groups them under it. */
  readonly style: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly size: string | null;
    readonly colour: string | null;
    /** The style's sizes and colours, in the owner's order (S, M, L). */
    readonly sizes: readonly string[];
    readonly colours: readonly string[];
  } | null;
  /** The owner's list: a style is not sold itself. */
  readonly is_style: boolean;
}

export interface SaleLinePayload {
  readonly id: string;
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly barcode: string | null;
  readonly quantity: string;
  readonly list_price: string;
  readonly unit_price: string;
  readonly line_total: string;
  /** Read from a scale label: the label's price is the line total. */
  readonly scale_label: boolean;
  /** Taken off by a promotion (already out of the line total). */
  readonly discount: string;
  readonly promotion: string | null;
  /** On a sale: how much has come back so far. */
  readonly returned_quantity: string;
  readonly restock: boolean | null;
}

export interface SalePayload {
  readonly id: string;
  readonly number: number;
  readonly kind: 'sale' | 'return';
  readonly status: 'completed' | 'voided';
  readonly branch: { readonly id: string; readonly name: string };
  readonly shift_id: string;
  readonly cashier: { readonly id: string; readonly name: string };
  readonly created_at: string;
  readonly subtotal: string;
  readonly total: string;
  readonly tax_rate: string;
  readonly tax_included: string;
  readonly price_changed: boolean;
  readonly approved_by: string | null;
  readonly reason: string | null;
  readonly original: { readonly id: string; readonly number: number } | null;
  /** Phase 3: the customer, what promotions took off, and a sale made offline. */
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string } | null;
  readonly discount: string;
  /** Phase 4: an online order's delivery fee, inside the total. */
  readonly delivery_fee: string;
  readonly offline: boolean;
  readonly sold_at: string | null;
  readonly price_review: boolean;
  /** The e-receipt sent to the tax authority, if any. */
  readonly e_receipt: { readonly status: string; readonly uuid: string } | null;
  readonly voided_at: string | null;
  readonly void_reason: string | null;
  readonly lines: readonly SaleLinePayload[];
  readonly payments: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly amount: string;
    readonly tendered: string | null;
  }[];
  readonly change: string;
  readonly returns: readonly {
    readonly id: string;
    readonly number: number;
    readonly total: string;
  }[];
}

export interface TillShiftPayload extends ShiftPayload {
  readonly close_approved_by: string | null;
  readonly cash_movements: readonly {
    readonly amount: string;
    readonly reason: string;
    readonly at: string;
    readonly by: string;
  }[];
  readonly sales: {
    readonly count: number;
    readonly total: string;
    readonly returns: number;
    readonly returned: string;
    readonly voided: number;
    readonly price_changes: number;
  };
}

export interface DayPayload {
  readonly branch: { readonly id: string; readonly name: string };
  readonly date: string;
  readonly all_closed: boolean;
  readonly shifts: readonly TillShiftPayload[];
  readonly totals: {
    readonly sales: number;
    readonly sold: string;
    readonly returns: number;
    readonly returned: string;
    readonly voided: number;
    readonly net: string;
    readonly tax_included: string;
    readonly cash_difference: string;
  };
  readonly by_method: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly net: string;
  }[];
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

const SALE_INCLUDE = {
  branch: { select: { id: true, name: true } },
  creator: PERSON,
  original: { select: { id: true, number: true } },
  lines: {
    orderBy: { sortOrder: 'asc' },
    include: {
      returns: { select: { quantity: true, sale: { select: { status: true } } } },
      promotion: { select: { name: true } },
    },
  },
  customer: { select: { id: true, name: true, phone: true } },
  etaReceipts: { select: { status: true, uuid: true, receiptType: true } },
  payments: {
    orderBy: { createdAt: 'asc' },
    include: { method: { select: { name: true } } },
  },
  returns: { select: { id: true, number: true, total: true }, orderBy: { number: 'asc' } },
} as const satisfies Prisma.StoreSaleInclude;
type SaleRow = Prisma.StoreSaleGetPayload<{ include: typeof SALE_INCLUDE }>;

function salePayload(row: SaleRow): SalePayload {
  const payments = row.payments.map((p) => ({
    method_id: p.methodId,
    name: p.method.name,
    kind: p.methodKind,
    amount: money(p.amount).toString(),
    tendered: p.tendered === null ? null : money(p.tendered).toString(),
  }));
  const tenders: Tender[] = row.payments
    .filter((p) => money(p.amount).isPositive())
    .map((p) => ({
      kind: p.methodKind,
      amount: money(p.amount),
      tendered: p.tendered === null ? null : money(p.tendered),
    }));
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    status: row.status,
    branch: row.branch,
    shift_id: row.shiftId,
    cashier: { id: row.creator.id, name: personName(row.creator) },
    created_at: row.createdAt.toISOString(),
    subtotal: money(row.subtotal).toString(),
    total: money(row.total).toString(),
    tax_rate: money(row.taxRate).toString(),
    tax_included: money(row.taxIncluded).toString(),
    // Promotions are not a price change; an override or an old scale label is.
    price_changed: !money(row.subtotal)
      .subtract(money(row.discount))
      .add(money(row.deliveryFee))
      .equals(money(row.total)),
    delivery_fee: money(row.deliveryFee).toString(),
    approved_by: row.approvedBy,
    reason: row.reason,
    original: row.original,
    customer: row.customer,
    discount: money(row.discount).toString(),
    offline: row.offline,
    sold_at: row.soldAt ? row.soldAt.toISOString() : null,
    price_review: row.priceReview,
    e_receipt: (() => {
      const r = row.etaReceipts.find((x) => x.receiptType === (row.kind === 'sale' ? 's' : 'r'));
      return r ? { status: r.status, uuid: r.uuid } : null;
    })(),
    voided_at: row.voidedAt ? row.voidedAt.toISOString() : null,
    void_reason: row.voidReason,
    lines: row.lines.map((l) => ({
      id: l.id,
      product_id: l.productId,
      name_ar: l.nameAr,
      name_en: l.nameEn,
      unit: l.unit,
      barcode: l.barcode,
      quantity: quantity(l.quantity).toString(),
      list_price: money(l.listPrice).toString(),
      unit_price: money(l.unitPrice).toString(),
      line_total: money(l.lineTotal).toString(),
      scale_label: l.scaleLabel,
      discount: money(l.discount).toString(),
      promotion: l.promotion?.name ?? null,
      returned_quantity: Decimal.sum(
        l.returns.map((r) => quantity(r.quantity)),
        3,
      ).toString(),
      restock: l.restock,
    })),
    payments,
    change: change(tenders).toString(),
    returns: row.returns.map((r) => ({
      id: r.id,
      number: r.number,
      total: money(r.total).toString(),
    })),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function shiftRequired(): AppException {
  return new AppException(ERROR_CODES.SHIFT_REQUIRED, 409);
}

function badState(): AppException {
  return new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
}

function branchPayload(row: {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  taxRate: { toString(): string };
  warehouseId: string | null;
}): TillBranch {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    phone: row.phone,
    tax_rate: money(row.taxRate).toString(),
    warehouse_id: row.warehouseId,
  };
}

const BRANCH_SELECT = {
  id: true,
  name: true,
  address: true,
  phone: true,
  taxRate: true,
  warehouseId: true,
} as const;

@Injectable()
export class SupermarketService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Who I am
  // -------------------------------------------------------------------------

  me(ctx: AuthContext): Promise<SupermarketMePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      const company = await tx.company.findUnique({
        where: { id: ctx.companyId },
        select: { currency: true, timezone: true },
      });
      const settings = await tx.supermarketSettings.findUnique({
        where: { companyId: ctx.companyId },
        select: { scalePrefix: true, expiryWarningDays: true },
      });
      const base = {
        enabled: access.enabled,
        activity: access.activity,
        owner: access.owner,
        role: access.role,
        user_id: ctx.userId,
        actions: actionsOf(access),
        currency: company?.currency ?? 'EGP',
        time_zone: company?.timezone ?? 'Africa/Cairo',
        scale_prefix: settings?.scalePrefix ?? '21',
        expiry_warning_days: settings?.expiryWarningDays ?? 3,
      };
      const working = access.owner || access.role !== null;
      if (!access.enabled || !working) {
        return {
          ...base,
          branch: null,
          branches: [],
          has_pin: false,
          methods: [],
          refund_reasons: [],
          approvers: [],
        };
      }
      let branches: TillBranch[];
      let branch: TillBranch | null = null;
      if (access.owner) {
        const rows = await tx.restaurantBranch.findMany({
          where: { archivedAt: null },
          select: BRANCH_SELECT,
          orderBy: { name: 'asc' },
        });
        branches = rows.map(branchPayload);
      } else {
        const row = access.branchId
          ? await tx.restaurantBranch.findFirst({
              where: { id: access.branchId },
              select: BRANCH_SELECT,
            })
          : null;
        branch = row ? branchPayload(row) : null;
        branches = branch ? [branch] : [];
      }
      await ensureCashMethod(tx, ctx.companyId);
      const methods = await tx.restaurantPaymentMethod.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, kind: true, onAccount: true },
      });
      const reasons = await tx.restaurantReason.findMany({
        where: { kind: 'refund', active: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true },
      });
      const pins = await tx.posPin.findMany({ select: { userId: true } });
      const withPin = new Set(pins.map((p) => p.userId));
      const approvers = await this.approverList(tx, withPin, access.owner ? null : access.branchId);
      return {
        ...base,
        branch,
        branches,
        has_pin: withPin.has(ctx.userId),
        methods: methods.map((m) => ({
          id: m.id,
          name: m.name,
          kind: m.kind,
          on_account: m.onAccount,
        })),
        refund_reasons: reasons,
        approvers,
      };
    });
  }

  private async approverList(
    tx: TenantClient,
    withPin: ReadonlySet<string>,
    branchId: string | null,
  ): Promise<SupermarketMePayload['approvers']> {
    const supervisors = await tx.restaurantStaff.findMany({
      where: {
        role: { in: ['supervisor', 'branch_manager'] },
        active: true,
        ...(branchId ? { branchId } : {}),
        employee: { status: 'active', deletedAt: null, userId: { not: null } },
        branch: { archivedAt: null },
      },
      select: {
        branchId: true,
        employee: { select: { firstName: true, lastName: true, userId: true } },
      },
    });
    const owners = await tx.user.findMany({
      where: { status: 'active', role: { key: { in: [...OWNER_ROLES] } } },
      select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
    });
    return [
      ...supervisors
        .filter((s) => s.employee.userId !== null && withPin.has(s.employee.userId))
        .map((s) => ({
          user_id: s.employee.userId as string,
          name: `${s.employee.firstName} ${s.employee.lastName}`.trim(),
          branch_id: s.branchId,
        })),
      ...owners
        .filter((o) => withPin.has(o.id))
        .map((o) => ({ user_id: o.id, name: personName(o), branch_id: null })),
    ];
  }

  /** A supervisor or the owner sets the PIN they approve with, confirming their password. */
  async setPin(
    ctx: AuthContext,
    dto: SetPinDto,
    origin: RequestOrigin,
  ): Promise<{ has_pin: true }> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'approve');
      const user = await tx.user.findUnique({
        where: { id: ctx.userId },
        select: { passwordHash: true },
      });
      if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, dto.password)))
        throw fieldError({ password: ['invalid'] });
      const pinHash = await hashPassword(dto.pin);
      await tx.posPin.upsert({
        where: { userId: ctx.userId },
        create: { userId: ctx.userId, companyId: ctx.companyId, pinHash },
        update: { pinHash },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'POS_PIN_CHANGED',
        entityType: 'user',
        entityId: ctx.userId,
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
    });
    return { has_pin: true };
  }

  private pinKey(companyId: string, userId: string, kind: 'fail' | 'lock'): string {
    return `pos:pin-${kind}:${companyId}:${userId}`;
  }

  /**
   * Who approves this: the caller, when they may approve themselves;
   * otherwise a supervisor of the branch, or the owner, by PIN. Returns the
   * approver's user id.
   */
  private async approver(
    tx: TenantClient,
    ctx: AuthContext,
    access: SupermarketAccess,
    branchId: string,
    approval: ApprovalDto | undefined,
  ): Promise<string> {
    if (allows(access, 'approve')) return ctx.userId;
    if (!approval) throw fieldError({ approval: ['required'] });
    const lockKey = this.pinKey(ctx.companyId, approval.user_id, 'lock');
    if ((await this.redis.ttl(lockKey)) > 0) throw fieldError({ approval: ['locked'] });
    const pin = await tx.posPin.findUnique({
      where: { userId: approval.user_id },
      select: { pinHash: true },
    });
    const allowed = pin !== null && (await this.mayApprove(tx, approval.user_id, branchId));
    const valid = allowed && pin !== null && (await verifyPassword(pin.pinHash, approval.pin));
    if (!valid) {
      // Wrong PINs are counted per approver over a window; the fifth locks the PIN.
      const failKey = this.pinKey(ctx.companyId, approval.user_id, 'fail');
      const count = await this.redis.incr(failKey);
      if (count === 1) await this.redis.expire(failKey, PIN_LOCK_SECONDS);
      if (count >= PIN_ATTEMPTS) {
        await this.redis.incr(lockKey);
        await this.redis.expire(lockKey, PIN_LOCK_SECONDS);
      }
      throw fieldError({ approval: ['invalid'] });
    }
    return approval.user_id;
  }

  /** The owner, or an active supervisor of this branch. */
  private async mayApprove(tx: TenantClient, userId: string, branchId: string): Promise<boolean> {
    const user = await tx.user.findFirst({
      where: { id: userId, status: 'active' },
      select: { role: { select: { key: true } }, employee: { select: { id: true } } },
    });
    if (!user) return false;
    if (OWNER_ROLES.includes(user.role.key)) return true;
    if (!user.employee) return false;
    const staff = await tx.restaurantStaff.findFirst({
      where: {
        employeeId: user.employee.id,
        role: { in: ['supervisor', 'branch_manager'] },
        active: true,
        branchId,
        employee: { status: 'active', deletedAt: null },
      },
      select: { employeeId: true },
    });
    return staff !== null;
  }

  // -------------------------------------------------------------------------
  // Products: the catalogue the till keeps, and barcodes
  // -------------------------------------------------------------------------

  /** Every product on sale, with its price and barcodes — the till searches it locally. */
  catalogue(ctx: AuthContext): Promise<CatalogueProduct[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      // The till, and whoever sets promotions, picks from it.
      if (!access.owner && !allows(access, 'prices')) requireAction(access, 'sell');
      // Priced for the branch of the open till, else the member's own branch.
      const shift = await tx.restaurantShift.findFirst({
        where: { userId: ctx.userId, closedAt: null },
        select: { branchId: true },
      });
      return this.loadCatalogue(tx, false, shift?.branchId ?? access.branchId);
    });
  }

  /** The owner's product list, inactive products too, for setting barcodes. */
  products(ctx: AuthContext): Promise<CatalogueProduct[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      return this.loadCatalogue(tx, true, null);
    });
  }

  private async loadCatalogue(
    tx: TenantClient,
    all: boolean,
    branchId: string | null,
  ): Promise<CatalogueProduct[]> {
    const rows = await tx.product.findMany({
      // A style is not sold itself: the till sees its sizes and colours.
      where: { deletedAt: null, ...(all ? {} : { status: 'active', isStyle: false }) },
      orderBy: [{ nameEn: 'asc' }],
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        sku: true,
        unit: true,
        sellingPrice: true,
        soldByWeight: true,
        orderDirect: true,
        scaleCode: true,
        barcodes: { select: { code: true, packQuantity: true }, orderBy: { createdAt: 'asc' } },
        isStyle: true,
        size: true,
        colour: true,
        style: {
          select: { id: true, nameAr: true, nameEn: true, styleSizes: true, styleColours: true },
        },
      },
    });
    const now = new Date();
    const prices = branchId
      ? pricesAt(
          rows.map((r) => ({ id: r.id, base: money(r.sellingPrice) })),
          await loadStorePrices(tx, branchId, null, now),
          branchId,
          now,
        )
      : null;
    return rows.map((r) => ({
      id: r.id,
      name_ar: r.nameAr,
      name_en: r.nameEn,
      sku: r.sku,
      unit: r.unit,
      price: (prices?.get(r.id)?.price ?? money(r.sellingPrice)).toString(),
      base_price: money(r.sellingPrice).toString(),
      price_source: prices?.get(r.id)?.source ?? 'base',
      sold_by_weight: r.soldByWeight,
      order_direct: r.orderDirect,
      scale_code: r.scaleCode,
      barcodes: r.barcodes.map((b) => ({
        code: b.code,
        pack_quantity: quantity(b.packQuantity).toString(),
      })),
      style: r.style
        ? {
            id: r.style.id,
            name_ar: r.style.nameAr,
            name_en: r.style.nameEn,
            size: r.size,
            colour: r.colour,
            sizes: r.style.styleSizes,
            colours: r.style.styleColours,
          }
        : null,
      is_style: r.isStyle,
    }));
  }

  async updateProduct(
    ctx: AuthContext,
    id: string,
    dto: UpdateProductDto,
    origin: RequestOrigin,
  ): Promise<CatalogueProduct> {
    try {
      return await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveSupermarket(tx, ctx));
        const product = await tx.product.findFirst({
          where: { id, deletedAt: null },
          select: {
            id: true,
            soldByWeight: true,
            orderDirect: true,
            scaleCode: true,
            barcodes: { select: { code: true } },
          },
        });
        if (!product) throw notFound();
        const weighed = dto.sold_by_weight ?? product.soldByWeight;
        const scaleCode = dto.scale_code === undefined ? product.scaleCode : dto.scale_code;
        // Only a weighed product has a scale label.
        if (scaleCode !== null && !weighed) throw fieldError({ scale_code: ['not_weighed'] });
        if (dto.scale_code) {
          const clash = await tx.product.findFirst({
            where: { scaleCode: dto.scale_code, id: { not: id } },
            select: { nameAr: true, nameEn: true },
          });
          if (clash)
            throw new AppException(ERROR_CODES.VALIDATION_FAILED, 422, {
              fields: {
                scale_code: ['already_taken'],
                product_name_ar: [clash.nameAr],
                product_name_en: [clash.nameEn],
              },
            });
        }
        if (dto.barcodes) {
          const codes = dto.barcodes.map((b) => b.code);
          if (new Set(codes).size !== codes.length) throw fieldError({ barcodes: ['duplicate'] });
          for (const b of dto.barcodes) {
            if (!quantity(b.pack_quantity).isPositive())
              throw fieldError({ pack_quantity: ['invalid'] });
          }
          // One code is one product: name the product that already has it.
          const clash = await tx.productBarcode.findFirst({
            where: { code: { in: codes }, productId: { not: id } },
            select: { code: true, product: { select: { nameAr: true, nameEn: true } } },
          });
          if (clash)
            throw new AppException(ERROR_CODES.VALIDATION_FAILED, 422, {
              fields: {
                barcodes: ['already_taken'],
                code: [clash.code],
                product_name_ar: [clash.product.nameAr],
                product_name_en: [clash.product.nameEn],
              },
            });
          await tx.productBarcode.deleteMany({ where: { productId: id } });
          await tx.productBarcode.createMany({
            data: dto.barcodes.map((b) => ({
              id: generateId(),
              companyId: ctx.companyId,
              productId: id,
              code: b.code,
              packQuantity: quantity(b.pack_quantity).toString(),
            })),
          });
        }
        if (
          dto.sold_by_weight !== undefined ||
          dto.order_direct !== undefined ||
          scaleCode !== product.scaleCode
        ) {
          await tx.product.update({
            where: { id },
            data: {
              ...(dto.sold_by_weight !== undefined ? { soldByWeight: dto.sold_by_weight } : {}),
              ...(dto.order_direct !== undefined ? { orderDirect: dto.order_direct } : {}),
              ...(scaleCode !== product.scaleCode ? { scaleCode } : {}),
            },
          });
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'SUPERMARKET_PRODUCT_CHANGED',
          entityType: 'product',
          entityId: id,
          oldValues: {
            sold_by_weight: product.soldByWeight,
            order_direct: product.orderDirect,
            scale_code: product.scaleCode,
            barcodes: product.barcodes.map((b) => b.code),
          },
          newValues: {
            ...(dto.sold_by_weight !== undefined ? { sold_by_weight: dto.sold_by_weight } : {}),
            ...(dto.order_direct !== undefined ? { order_direct: dto.order_direct } : {}),
            ...(scaleCode !== product.scaleCode ? { scale_code: scaleCode } : {}),
            ...(dto.barcodes ? { barcodes: dto.barcodes.map((b) => b.code) } : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        const [row] = (await this.loadCatalogue(tx, true, null)).filter((p) => p.id === id);
        if (!row) throw notFound();
        return row;
      });
    } catch (error) {
      // Two owners saving the same new code at once.
      if (isUniqueViolation(error))
        throw fieldError(
          dto.scale_code ? { scale_code: ['already_taken'] } : { barcodes: ['already_taken'] },
        );
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Tills (cashier shifts)
  // -------------------------------------------------------------------------

  currentShift(ctx: AuthContext): Promise<TillShiftPayload | null> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sell');
      const row = await tx.restaurantShift.findFirst({
        where: { userId: ctx.userId, closedAt: null },
        select: { id: true },
      });
      return row ? this.tillShift(tx, row.id) : null;
    });
  }

  async openShift(
    ctx: AuthContext,
    dto: OpenTillDto,
    origin: RequestOrigin,
  ): Promise<TillShiftPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveSupermarket(tx, ctx);
        requireAction(access, 'sell');
        const branchId = await branchFor(tx, access, dto.branch_id);
        const open = await tx.restaurantShift.findFirst({
          where: { userId: ctx.userId, closedAt: null },
          select: { id: true },
        });
        if (open) throw new AppException(ERROR_CODES.SHIFT_ALREADY_OPEN, 409);
        const id = generateId();
        await tx.restaurantShift.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            userId: ctx.userId,
            openingCash: dto.opening_cash,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_SHIFT_OPENED',
          entityType: 'restaurant_shift',
          entityId: id,
          newValues: { branch_id: branchId, opening_cash: dto.opening_cash },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.tillShift(tx, id);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppException(ERROR_CODES.SHIFT_ALREADY_OPEN, 409);
      throw error;
    }
  }

  /**
   * The cashier closes their own till by counting it. A drawer that does not
   * match needs a note and a supervisor's sign-off. A supervisor (their
   * branch) or the owner may close a till someone forgot to close.
   */
  closeShift(
    ctx: AuthContext,
    id: string,
    dto: CloseTillDto,
    origin: RequestOrigin,
  ): Promise<TillShiftPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sell');
      await tx.$executeRaw`SELECT 1 FROM restaurant_shifts WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.restaurantShift.findFirst({ where: { id }, include: SHIFT_INCLUDE });
      if (!row) throw notFound();
      const own = row.userId === ctx.userId;
      const supervisorHere =
        allows(access, 'sales.view_branch') && (access.owner || access.branchId === row.branchId);
      if (!own && !supervisorHere) throw notFound();
      if (row.closedAt) throw badState();
      const expected = money(shiftPayload(row).expected_cash);
      const counted = money(dto.counted_cash);
      const difference = counted.subtract(expected);
      const note = dto.note?.trim() || null;
      let approvedBy: string | null = null;
      if (!difference.isZero()) {
        if (!note) throw fieldError({ note: ['required'] });
        approvedBy = await this.approver(tx, ctx, access, row.branchId, dto.approval);
      }
      await tx.restaurantShift.update({
        where: { id },
        data: {
          closedAt: new Date(),
          closedBy: ctx.userId,
          expectedCash: expected.toString(),
          countedCash: counted.toString(),
          closeNote: note,
          closeApprovedBy: approvedBy,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_SHIFT_CLOSED',
        entityType: 'restaurant_shift',
        entityId: id,
        newValues: {
          expected_cash: expected.toString(),
          counted_cash: counted.toString(),
          difference: difference.toString(),
          ...(approvedBy ? { approved_by: approvedBy } : {}),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.tillShift(tx, id);
    });
  }

  /** Cash put into or taken out of the caller's own open till, always with a reason. */
  moveCash(
    ctx: AuthContext,
    id: string,
    dto: CashMoveDto,
    origin: RequestOrigin,
  ): Promise<TillShiftPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'cash.move');
      await tx.$executeRaw`SELECT 1 FROM restaurant_shifts WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.restaurantShift.findFirst({
        where: { id, userId: ctx.userId },
        include: SHIFT_INCLUDE,
      });
      if (!row) throw notFound();
      if (row.closedAt) throw badState();
      const amount = money(dto.amount);
      if (amount.isNegative() && amount.abs().compare(money(shiftPayload(row).expected_cash)) > 0)
        throw fieldError({ amount: ['too_large'] });
      const movementId = generateId();
      await tx.posCashMovement.create({
        data: {
          id: movementId,
          companyId: ctx.companyId,
          shiftId: id,
          amount: amount.toString(),
          reason: dto.reason,
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'POS_CASH_MOVED',
        entityType: 'restaurant_shift',
        entityId: id,
        newValues: { amount: amount.toString(), reason: dto.reason },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.tillShift(tx, id);
    });
  }

  listShifts(ctx: AuthContext, query: ShiftsQueryDto): Promise<TillShiftPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sales.view_branch');
      const branchId = access.owner ? query.branch_id : (access.branchId ?? '');
      const range = query.date ? await this.dayRange(tx, ctx, query.date) : null;
      const rows = await tx.restaurantShift.findMany({
        where: {
          ...(branchId ? { branchId } : {}),
          ...(range ? { openedAt: { gte: range.from, lt: range.to } } : {}),
        },
        orderBy: { openedAt: 'desc' },
        take: 60,
        select: { id: true },
      });
      return Promise.all(rows.map((r) => this.tillShift(tx, r.id)));
    });
  }

  getShift(ctx: AuthContext, id: string): Promise<TillShiftPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sell');
      const row = await tx.restaurantShift.findFirst({
        where: { id },
        select: { userId: true, branchId: true },
      });
      if (!row) throw notFound();
      const own = row.userId === ctx.userId;
      const branch =
        allows(access, 'sales.view_branch') && (access.owner || access.branchId === row.branchId);
      if (!own && !branch) throw notFound();
      return this.tillShift(tx, id);
    });
  }

  private async tillShift(tx: TenantClient, id: string): Promise<TillShiftPayload> {
    const row = await tx.restaurantShift.findUniqueOrThrow({
      where: { id },
      include: SHIFT_INCLUDE,
    });
    const moves = await tx.posCashMovement.findMany({
      where: { shiftId: id },
      orderBy: { createdAt: 'asc' },
      include: { creator: PERSON },
    });
    const sales = await tx.storeSale.findMany({
      where: { shiftId: id },
      select: { kind: true, status: true, total: true, subtotal: true },
    });
    const done = sales.filter((s) => s.kind === 'sale' && s.status === 'completed');
    const returns = sales.filter((s) => s.kind === 'return');
    return {
      ...shiftPayload(row),
      close_approved_by: row.closeApprovedBy,
      cash_movements: moves.map((m) => ({
        amount: money(m.amount).toString(),
        reason: m.reason,
        at: m.createdAt.toISOString(),
        by: personName(m.creator),
      })),
      sales: {
        count: done.length,
        total: Decimal.sum(
          done.map((s) => money(s.total)),
          2,
        ).toString(),
        returns: returns.length,
        returned: Decimal.sum(
          returns.map((s) => money(s.total)),
          2,
        ).toString(),
        voided: sales.filter((s) => s.status === 'voided').length,
        price_changes: done.filter((s) => !money(s.total).equals(money(s.subtotal))).length,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Selling
  // -------------------------------------------------------------------------

  async createSale(
    ctx: AuthContext,
    dto: CreateSaleDto,
    origin: RequestOrigin,
  ): Promise<SalePayload> {
    let saleId: string;
    try {
      saleId = await this.tenant(ctx, async (tx) => {
        const access = await resolveSupermarket(tx, ctx);
        requireAction(access, 'sell');
        const seen = await tx.storeSale.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true, kind: true, createdBy: true },
        });
        if (seen) {
          if (seen.kind !== 'sale' || seen.createdBy !== ctx.userId)
            throw fieldError({ client_key: ['already_taken'] });
          return seen.id;
        }
        // Offline: the sale happened at sold_at (never later than now), in the till open then.
        const offline = dto.offline === true;
        const nowAt = new Date();
        const soldAt =
          offline && dto.sold_at
            ? new Date(Math.min(Date.parse(dto.sold_at), nowAt.getTime()))
            : null;
        const shift =
          (await tx.restaurantShift.findFirst({
            where: { userId: ctx.userId, closedAt: null },
            select: { id: true, branchId: true },
          })) ??
          (soldAt
            ? await tx.restaurantShift.findFirst({
                where: {
                  userId: ctx.userId,
                  openedAt: { lte: soldAt },
                  closedAt: { gte: soldAt },
                },
                orderBy: { openedAt: 'desc' },
                select: { id: true, branchId: true },
              })
            : null);
        if (!shift) throw shiftRequired();
        if (!access.owner && shift.branchId !== access.branchId) throw shiftRequired();

        // The branch: its counter is taken under a row lock, so receipt numbers never repeat.
        await tx.$executeRaw`SELECT 1 FROM restaurant_branches WHERE id = ${shift.branchId}::uuid FOR UPDATE`;
        const branch = await tx.restaurantBranch.findUniqueOrThrow({
          where: { id: shift.branchId },
          select: { id: true, warehouseId: true, taxRate: true, nextSaleNumber: true },
        });
        if (!branch.warehouseId) throw fieldError({ branch: ['warehouse_required'] });

        // Products, priced on the server.
        const ids = [...new Set(dto.lines.map((l) => l.product_id))];
        const products = await tx.product.findMany({
          where: { id: { in: ids }, deletedAt: null, status: 'active', isStyle: false },
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            unit: true,
            sellingPrice: true,
            soldByWeight: true,
            scaleCode: true,
            barcodes: { select: { code: true } },
          },
        });
        const byId = new Map(products.map((p) => [p.id, p]));
        // Prices: the branch's price now (a scheduled change or a markdown), else the product's own.
        const now = soldAt ?? nowAt;
        const prices = pricesAt(
          products.map((p) => ({ id: p.id, base: money(p.sellingPrice) })),
          await loadStorePrices(tx, branch.id, ids, now),
          branch.id,
          now,
        );
        const company = await tx.company.findUniqueOrThrow({
          where: { id: ctx.companyId },
          select: { timezone: true },
        });
        const promotions = (await loadPromotions(tx, branch.id, now))
          .map(ruleOf)
          .filter((r) => promotionRuns(r, branch.id, now, company.timezone));
        const settings = await tx.supermarketSettings.findUnique({
          where: { companyId: ctx.companyId },
          select: { scalePrefix: true },
        });
        const prefix = settings?.scalePrefix ?? '21';
        const lines = dto.lines.map((line, index) => {
          const at = `lines.${String(index)}`;
          const product = byId.get(line.product_id);
          if (!product) throw fieldError({ [`${at}.product_id`]: ['not_found'] });
          const listPrice = prices.get(product.id)?.price ?? money(product.sellingPrice);
          // A scale label: its price is charged, its weight worked out here.
          const label =
            line.barcode && product.scaleCode ? parseScaleLabel(line.barcode, prefix) : null;
          if (label && label.scaleCode === product.scaleCode) {
            if (line.unit_price !== undefined)
              throw fieldError({ [`${at}.unit_price`]: ['locked'] });
            const weight = labelWeight(label.price, listPrice);
            if (!weight) throw fieldError({ [`${at}.barcode`]: ['invalid'] });
            return {
              product,
              quantity: weight.quantity,
              listPrice,
              unitPrice: listPrice,
              labelTotal: label.price,
              labelMismatch: !weight.matches,
              barcode: line.barcode ?? null,
              discount: null,
              promotion: null,
              charged: offline && line.charged !== undefined ? money(line.charged) : null,
            };
          }
          const q = quantity(line.quantity);
          const problem = quantityProblem(q, product.soldByWeight);
          if (problem) throw fieldError({ [`${at}.quantity`]: [problem] });
          if (line.barcode && !product.barcodes.some((b) => b.code === line.barcode))
            throw fieldError({ [`${at}.barcode`]: ['not_found'] });
          const unitPrice = line.unit_price === undefined ? listPrice : money(line.unit_price);
          // The best promotion, on a line at the product's own price.
          const promotion = unitPrice.equals(listPrice)
            ? bestPromotion(promotions, product.id, q, unitPrice)
            : null;
          return {
            product,
            quantity: q,
            listPrice,
            unitPrice,
            labelTotal: null,
            labelMismatch: false,
            barcode: line.barcode ?? null,
            discount: promotion?.discount ?? null,
            promotion,
            charged: offline && line.charged !== undefined ? money(line.charged) : null,
          };
        });
        const totals = basketTotals(lines);
        // Offline, what the till charged stands; a difference from the server's prices is reviewed.
        const priceReview =
          offline &&
          (totals.overridden ||
            lines.some((l) => l.charged && !l.charged.equals(lineCharge({ ...l, charged: null }))));

        // The customer, and anything taken on their account.
        const customer = dto.customer_id
          ? await tx.storeCustomer.findFirst({
              where: { id: dto.customer_id, archivedAt: null },
              select: { id: true },
            })
          : null;
        if (dto.customer_id && !customer) throw fieldError({ customer_id: ['not_found'] });

        // The money: active methods, exactly the total.
        const methodIds = [...new Set(dto.payments.map((p) => p.method_id))];
        const methods = await tx.restaurantPaymentMethod.findMany({
          where: { id: { in: methodIds }, active: true },
          select: { id: true, kind: true, onAccount: true },
        });
        const kinds = new Map(methods.map((m) => [m.id, m.kind]));
        const accountIds = new Set(methods.filter((m) => m.onAccount).map((m) => m.id));
        const onAccount = Decimal.sum(
          dto.payments.filter((p) => accountIds.has(p.method_id)).map((p) => money(p.amount)),
          2,
        );
        let overLimit = false;
        if (onAccount.isPositive()) {
          if (!customer) throw fieldError({ customer_id: ['required'] });
          const account = await lockedBalance(tx, customer.id);
          if (!account) throw fieldError({ customer_id: ['not_found'] });
          const problem = creditProblem(account.creditLimit, account.balance, onAccount);
          if (problem === 'no_credit' && !offline) throw fieldError({ customer_id: ['no_credit'] });
          overLimit = problem !== null;
        }
        const approvedBy =
          (totals.overridden || overLimit) && !offline
            ? await this.approver(tx, ctx, access, branch.id, dto.approval)
            : null;
        const tenders: (Tender & { methodId: string })[] = dto.payments.map((p, index) => {
          const kind = kinds.get(p.method_id);
          if (!kind) throw fieldError({ [`payments.${String(index)}.method_id`]: ['not_found'] });
          return {
            methodId: p.method_id,
            kind,
            amount: money(p.amount),
            tendered: p.tendered === undefined ? null : money(p.tendered),
          };
        });
        const problem = tenderProblem(totals.total, tenders);
        if (problem) {
          const field =
            'index' in problem
              ? `payments.${String(problem.index)}.${problem.field}`
              : problem.field;
          throw fieldError({ [field]: [problem.code] });
        }

        // Stock out of the branch's warehouse, one movement per product.
        const id = generateId();
        const { costs, short } = await this.takeStock(
          tx,
          ctx,
          branch.warehouseId,
          id,
          lines,
          offline,
        );

        await tx.restaurantBranch.update({
          where: { id: branch.id },
          data: { nextSaleNumber: { increment: 1 } },
        });
        const taxRate = money(branch.taxRate);
        await tx.storeSale.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId: branch.id,
            shiftId: shift.id,
            number: branch.nextSaleNumber,
            kind: 'sale',
            subtotal: totals.subtotal.toString(),
            total: totals.total.toString(),
            taxRate: taxRate.toString(),
            taxIncluded: vatIncluded(totals.total, taxRate).toString(),
            approvedBy,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
            customerId: customer?.id ?? null,
            discount: Decimal.sum(
              lines.map((l) => l.discount ?? money('0')),
              2,
            ).toString(),
            offline,
            soldAt,
            priceReview: priceReview || (offline && overLimit) || short,
          },
        });
        await tx.storeSaleLine.createMany({
          data: lines.map((l, index) => ({
            id: generateId(),
            companyId: ctx.companyId,
            saleId: id,
            productId: l.product.id,
            nameAr: l.product.nameAr,
            nameEn: l.product.nameEn,
            unit: l.product.unit,
            barcode: l.barcode,
            quantity: l.quantity.toString(),
            listPrice: l.listPrice.toString(),
            unitPrice: l.unitPrice.toString(),
            lineTotal: lineCharge(l).toString(),
            unitCost: costs.get(l.product.id)?.toString() ?? null,
            sortOrder: index,
            scaleLabel: l.labelTotal !== null,
            discount: (l.charged ? money('0') : (l.discount ?? money('0'))).toString(),
            promotionId: l.charged ? null : (l.promotion?.promotionId ?? null),
          })),
        });
        if (customer && onAccount.isPositive()) {
          await tx.storeCustomerEntry.create({
            data: {
              id: generateId(),
              companyId: ctx.companyId,
              customerId: customer.id,
              kind: 'sale',
              amount: onAccount.toString(),
              saleId: id,
              shiftId: shift.id,
              createdBy: ctx.userId,
            },
          });
        }
        if (tenders.length > 0) {
          await tx.storeSalePayment.createMany({
            data: tenders.map((t) => ({
              id: generateId(),
              companyId: ctx.companyId,
              saleId: id,
              shiftId: shift.id,
              methodId: t.methodId,
              methodKind: t.kind,
              amount: t.amount.toString(),
              tendered:
                t.tendered && t.tendered.compare(t.amount) > 0 ? t.tendered.toString() : null,
              createdBy: ctx.userId,
            })),
          });
        }
        // The e-receipt, once the sale's lines and payments are written.
        await issueEtaReceipt(tx, ctx.companyId, id, 'sale');
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'SUPERMARKET_SALE_COMPLETED',
          entityType: 'store_sale',
          entityId: id,
          newValues: {
            number: branch.nextSaleNumber,
            branch_id: branch.id,
            total: totals.total.toString(),
            lines: lines.length,
            ...(approvedBy ? { price_changed: true, approved_by: approvedBy } : {}),
            ...(customer ? { customer_id: customer.id } : {}),
            ...(onAccount.isPositive() ? { on_account: onAccount.toString() } : {}),
            ...(offline
              ? { offline: true, sold_at: soldAt?.toISOString() ?? null, price_review: priceReview }
              : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return id;
      });
    } catch (error) {
      // The same basket, sent twice at once: the second insert hits the key.
      if (!isUniqueViolation(error)) throw error;
      const first = await this.tenant(ctx, (tx) =>
        tx.storeSale.findFirst({ where: { clientKey: dto.client_key }, select: { id: true } }),
      );
      if (!first) throw error;
      saleId = first.id;
    }
    return this.getSale(ctx, saleId);
  }

  /**
   * Take the basket's products out of the warehouse. Locks the products,
   * then the balances (the ledger's one order); returns the unit cost each
   * product left at — the location's average, or the product's cost price
   * where the location holds none.
   */
  private async takeStock(
    tx: TenantClient,
    ctx: AuthContext,
    warehouseId: string,
    saleId: string,
    lines: readonly { product: { id: string }; quantity: Decimal }[],
    offline = false,
  ): Promise<{ costs: Map<string, Decimal>; short: boolean }> {
    const used = new Map<string, Decimal>();
    for (const l of lines)
      used.set(l.product.id, (used.get(l.product.id) ?? quantity('0')).add(l.quantity));
    const productIds = [...used.keys()].sort();
    const lockedProducts = await this.ledger.lockProducts(tx, productIds);
    const locked = await this.ledger.lock(
      tx,
      ctx.companyId,
      productIds.map((productId) => ({ productId, warehouseId })),
    );
    const company = await tx.company.findFirstOrThrow({ select: { allowNegativeStock: true } });
    const costs = new Map<string, Decimal>();
    const entries: LedgerEntry[] = [];
    let short = false;
    for (const productId of productIds) {
      const product = lockedProducts.get(productId);
      const balance = locked.get(`${productId}|${warehouseId}`);
      let amount = used.get(productId);
      if (!product || !balance || !amount) continue;
      const cost = balance.quantity.isPositive() ? balance.averageCost : product.costPrice;
      costs.set(productId, cost);
      // An offline sale already happened and is never refused: where the
      // company keeps stock from going negative, take what the books hold
      // and leave the difference for review.
      if (offline && !company.allowNegativeStock && balance.quantity.compare(amount) < 0) {
        short = true;
        amount = balance.quantity.isPositive() ? balance.quantity : quantity('0');
        if (!amount.isPositive()) continue;
      }
      entries.push({
        productId,
        warehouseId,
        type: 'sale',
        quantity: amount.negate(),
        unitCost: cost,
        referenceType: 'store_sale',
        referenceId: saleId,
      });
    }
    const before = new Map(
      productIds.map((productId) => [
        productId,
        locked.get(`${productId}|${warehouseId}`)?.quantity ?? quantity('0'),
      ]),
    );
    try {
      await this.ledger.post(
        tx,
        ctx.companyId,
        ctx.userId,
        locked,
        entries,
        new Date(),
        company.allowNegativeStock ? 'allow' : 'refuse',
      );
      // The dated part of that stock: lots, first expiry first out.
      for (const entry of entries) {
        await takeForSale(
          tx,
          ctx.companyId,
          ctx.userId,
          saleId,
          entry.productId,
          warehouseId,
          entry.quantity.negate(),
          before.get(entry.productId) ?? quantity('0'),
        );
      }
    } catch (error) {
      // The cashier needs to know which product is short, not just its id.
      if (error instanceof AppException && error.appErrorCode === ERROR_CODES.STOCK_INSUFFICIENT) {
        const productId = error.fields?.product_id?.[0] ?? '';
        const product = await tx.product.findFirst({
          where: { id: productId },
          select: { nameAr: true, nameEn: true, unit: true },
        });
        throw new AppException(ERROR_CODES.STOCK_INSUFFICIENT, 422, {
          fields: {
            ...error.fields,
            ...(product
              ? {
                  product_name_ar: [product.nameAr],
                  product_name_en: [product.nameEn],
                  unit: [product.unit],
                }
              : {}),
          },
        });
      }
      throw error;
    }
    return { costs, short };
  }

  /**
   * Phase 4: a delivered online order becomes a sale in the till that takes
   * the rider's cash — at the prices the customer agreed to, with its
   * delivery fee, paid as the rider was paid. The goods have already left,
   * so stock is never refused: what the books cannot cover is flagged for
   * review, as an offline sale is. The caller holds the branch's row lock.
   */
  async recordOnlineSale(
    tx: TenantClient,
    ctx: AuthContext,
    input: {
      readonly branchId: string;
      readonly shiftId: string;
      readonly customerId: string;
      readonly clientKey: string;
      readonly deliveryFee: Decimal;
      readonly method: { readonly id: string; readonly kind: PaymentKind };
      readonly soldAt: Date;
      readonly lines: readonly {
        readonly productId: string;
        readonly nameAr: string;
        readonly nameEn: string;
        readonly unit: string;
        readonly quantity: Decimal;
        readonly unitPrice: Decimal;
      }[];
    },
  ): Promise<{ id: string; number: number; total: Decimal }> {
    const branch = await tx.restaurantBranch.findUniqueOrThrow({
      where: { id: input.branchId },
      select: { id: true, warehouseId: true, taxRate: true, nextSaleNumber: true },
    });
    if (!branch.warehouseId) throw fieldError({ branch: ['warehouse_required'] });
    const id = generateId();
    const { costs, short } = await this.takeStock(
      tx,
      ctx,
      branch.warehouseId,
      id,
      input.lines.map((l) => ({ product: { id: l.productId }, quantity: l.quantity })),
      true,
    );
    const charged = input.lines.map((l) => lineTotal(l.quantity, l.unitPrice));
    const subtotal = Decimal.sum(charged, 2);
    const total = subtotal.add(input.deliveryFee);
    const taxRate = money(branch.taxRate);
    await tx.restaurantBranch.update({
      where: { id: branch.id },
      data: { nextSaleNumber: { increment: 1 } },
    });
    await tx.storeSale.create({
      data: {
        id,
        companyId: ctx.companyId,
        branchId: branch.id,
        shiftId: input.shiftId,
        number: branch.nextSaleNumber,
        kind: 'sale',
        subtotal: subtotal.toString(),
        total: total.toString(),
        taxRate: taxRate.toString(),
        taxIncluded: vatIncluded(total, taxRate).toString(),
        clientKey: input.clientKey,
        createdBy: ctx.userId,
        customerId: input.customerId,
        deliveryFee: input.deliveryFee.toString(),
        soldAt: input.soldAt,
        priceReview: short,
      },
    });
    await tx.storeSaleLine.createMany({
      data: input.lines.map((l, index) => ({
        id: generateId(),
        companyId: ctx.companyId,
        saleId: id,
        productId: l.productId,
        nameAr: l.nameAr,
        nameEn: l.nameEn,
        unit: l.unit,
        barcode: null,
        quantity: l.quantity.toString(),
        listPrice: l.unitPrice.toString(),
        unitPrice: l.unitPrice.toString(),
        lineTotal: (charged[index] ?? money('0')).toString(),
        unitCost: costs.get(l.productId)?.toString() ?? null,
        sortOrder: index,
        scaleLabel: false,
        discount: '0',
        promotionId: null,
      })),
    });
    if (total.isPositive()) {
      await tx.storeSalePayment.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          saleId: id,
          shiftId: input.shiftId,
          methodId: input.method.id,
          methodKind: input.method.kind,
          amount: total.toString(),
          tendered: null,
          createdBy: ctx.userId,
        },
      });
    }
    await issueEtaReceipt(tx, ctx.companyId, id, 'sale');
    return { id, number: branch.nextSaleNumber, total };
  }

  // -------------------------------------------------------------------------
  // Reading sales
  // -------------------------------------------------------------------------

  listSales(ctx: AuthContext, query: SalesQueryDto): Promise<SalePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sales.view_own');
      const range = query.date ? await this.dayRange(tx, ctx, query.date) : null;
      const where: Prisma.StoreSaleWhereInput = {
        ...(query.shift_id ? { shiftId: query.shift_id } : {}),
        ...(query.number ? { number: Number.parseInt(query.number, 10) } : {}),
        ...(range ? { createdAt: { gte: range.from, lt: range.to } } : {}),
      };
      if (access.owner) {
        if (query.branch_id) where.branchId = query.branch_id;
      } else if (allows(access, 'sales.view_branch')) {
        where.branchId = access.branchId ?? '';
      } else {
        // A cashier sees their own tills' sales, and can look a receipt up by its number to return it.
        where.branchId = access.branchId ?? '';
        if (!query.number) where.shift = { userId: ctx.userId };
      }
      const rows = await tx.storeSale.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: SALE_INCLUDE,
      });
      return rows.map(salePayload);
    });
  }

  getSale(ctx: AuthContext, id: string): Promise<SalePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sales.view_own');
      const row = await tx.storeSale.findFirst({
        where: { id, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
        include: SALE_INCLUDE,
      });
      if (!row) throw notFound();
      return salePayload(row);
    });
  }

  // -------------------------------------------------------------------------
  // Voids and returns
  // -------------------------------------------------------------------------

  /**
   * Cancel a whole sale while its till is still open: the stock comes back
   * at the cost it left at, and the money goes back out of that till.
   */
  async voidSale(
    ctx: AuthContext,
    id: string,
    dto: VoidSaleDto,
    origin: RequestOrigin,
  ): Promise<SalePayload> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sell');
      await tx.$executeRaw`SELECT 1 FROM store_sales WHERE id = ${id}::uuid FOR UPDATE`;
      const sale = await tx.storeSale.findFirst({
        where: { id, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
        select: {
          id: true,
          kind: true,
          status: true,
          number: true,
          branchId: true,
          shiftId: true,
          total: true,
          shift: { select: { closedAt: true } },
          payments: { select: { methodId: true, methodKind: true, amount: true } },
          _count: { select: { returns: true } },
        },
      });
      if (!sale) throw notFound();
      if (sale.kind !== 'sale' || sale.status !== 'completed' || sale._count.returns > 0)
        throw badState();
      if (sale.shift.closedAt !== null) throw badState();
      const approver = allows(access, 'void')
        ? ctx.userId
        : await this.approver(tx, ctx, access, sale.branchId, dto.approval);
      const reason = await resolveReason(tx, 'refund', dto.reason_id, dto.note, 'note');

      await this.putBack(tx, ctx, id, null);
      // Off the customer's account, and a return receipt to the tax authority.
      const entries = await tx.storeCustomerEntry.findMany({
        where: { saleId: id },
        select: { customerId: true, amount: true },
      });
      const owed = new Map<string, Decimal>();
      for (const e of entries)
        owed.set(e.customerId, (owed.get(e.customerId) ?? money('0')).add(money(e.amount)));
      for (const [customerId, amount] of owed) {
        if (amount.isZero()) continue;
        await tx.storeCustomerEntry.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            customerId,
            kind: 'void',
            amount: amount.negate().toString(),
            saleId: id,
            shiftId: sale.shiftId,
            createdBy: ctx.userId,
          },
        });
      }
      await tx.$executeRaw`SELECT 1 FROM restaurant_branches WHERE id = ${sale.branchId}::uuid FOR UPDATE`;
      await issueEtaReceipt(tx, ctx.companyId, id, 'void');
      const net = new Map<string, { kind: PaymentKind; amount: Decimal }>();
      for (const p of sale.payments) {
        const entry = net.get(p.methodId) ?? { kind: p.methodKind, amount: money('0') };
        entry.amount = entry.amount.add(money(p.amount));
        net.set(p.methodId, entry);
      }
      const back = [...net.entries()].filter(([, v]) => v.amount.isPositive());
      if (back.length > 0) {
        await tx.storeSalePayment.createMany({
          data: back.map(([methodId, v]) => ({
            id: generateId(),
            companyId: ctx.companyId,
            saleId: id,
            shiftId: sale.shiftId,
            methodId,
            methodKind: v.kind,
            amount: v.amount.negate().toString(),
            createdBy: ctx.userId,
          })),
        });
      }
      await tx.storeSale.update({
        where: { id },
        data: {
          status: 'voided',
          voidedAt: new Date(),
          voidedBy: ctx.userId,
          voidReason: reason.text,
          voidApprovedBy: approver,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'SUPERMARKET_SALE_VOIDED',
        entityType: 'store_sale',
        entityId: id,
        newValues: {
          number: sale.number,
          total: money(sale.total).toString(),
          reason: reason.text,
          approved_by: approver,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
    });
    return this.getSale(ctx, id);
  }

  /**
   * Return products from a sale: back on the shelf or damaged, with the
   * money given back out of the caller's open till at the sale's branch.
   */
  async returnSale(
    ctx: AuthContext,
    id: string,
    dto: ReturnSaleDto,
    origin: RequestOrigin,
  ): Promise<SalePayload> {
    let returnId: string;
    try {
      returnId = await this.tenant(ctx, async (tx) => {
        const access = await resolveSupermarket(tx, ctx);
        requireAction(access, 'sell');
        const seen = await tx.storeSale.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true, kind: true, originalSaleId: true },
        });
        if (seen) {
          if (seen.kind !== 'return' || seen.originalSaleId !== id)
            throw fieldError({ client_key: ['already_taken'] });
          return seen.id;
        }
        await tx.$executeRaw`SELECT 1 FROM store_sales WHERE id = ${id}::uuid FOR UPDATE`;
        const sale = await tx.storeSale.findFirst({
          where: { id, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
          include: {
            lines: { include: { returns: { select: { quantity: true, lineTotal: true } } } },
            payments: { select: { methodId: true, methodKind: true, amount: true } },
            returns: { select: { payments: { select: { methodId: true, amount: true } } } },
          },
        });
        if (!sale) throw notFound();
        if (sale.kind !== 'sale' || sale.status !== 'completed') throw badState();
        const shift = await tx.restaurantShift.findFirst({
          where: { userId: ctx.userId, branchId: sale.branchId, closedAt: null },
          select: { id: true },
        });
        if (!shift) throw shiftRequired();
        const approver = allows(access, 'return')
          ? ctx.userId
          : await this.approver(tx, ctx, access, sale.branchId, dto.approval);
        const reason = await resolveReason(tx, 'refund', dto.reason_id, dto.note, 'note');

        const byLine = new Map(sale.lines.map((l) => [l.id, l]));
        const seenLines = new Set<string>();
        const back = dto.lines.map((r, index) => {
          const line = byLine.get(r.line_id);
          if (!line || seenLines.has(r.line_id))
            throw fieldError({ [`lines.${String(index)}.line_id`]: ['not_found'] });
          seenLines.add(r.line_id);
          const q = quantity(r.quantity);
          const sold = quantity(line.quantity);
          const already = Decimal.sum(
            line.returns.map((x) => quantity(x.quantity)),
            3,
          );
          if (!q.isPositive() || q.compare(returnable(sold, already)) > 0)
            throw fieldError({ [`lines.${String(index)}.quantity`]: ['too_large'] });
          const refund = refundFor({
            quantity: q,
            unitPrice: money(line.unitPrice),
            soldQuantity: sold,
            lineTotal: money(line.lineTotal),
            returnedQuantity: already,
            refundedSoFar: Decimal.sum(
              line.returns.map((x) => money(x.lineTotal)),
              2,
            ),
          });
          return { line, quantity: q, refund, restock: r.restock };
        });
        const total = Decimal.sum(
          back.map((b) => b.refund),
          2,
        );

        // The money: each method gives back no more than it took on this sale.
        const taken = new Map<string, Decimal>();
        for (const p of [...sale.payments, ...sale.returns.flatMap((r) => r.payments)])
          taken.set(p.methodId, (taken.get(p.methodId) ?? money('0')).add(money(p.amount)));
        const methodIds = [...new Set(dto.refunds.map((r) => r.method_id))];
        const methods = await tx.restaurantPaymentMethod.findMany({
          where: { id: { in: methodIds } },
          select: { id: true, kind: true, onAccount: true },
        });
        const kinds = new Map(methods.map((m) => [m.id, m.kind]));
        const accountIds = new Set(methods.filter((m) => m.onAccount).map((m) => m.id));
        const refunds = dto.refunds.map((r, index) => {
          const kind = kinds.get(r.method_id);
          if (!kind) throw fieldError({ [`refunds.${String(index)}.method_id`]: ['not_found'] });
          const amount = money(r.amount);
          const problem = refundMethodProblem(amount, taken.get(r.method_id) ?? money('0'));
          if (problem) throw fieldError({ [`refunds.${String(index)}.amount`]: [problem] });
          return { methodId: r.method_id, kind, amount };
        });
        const refunded = Decimal.sum(
          refunds.map((r) => r.amount),
          2,
        );
        if (!refunded.equals(total)) throw fieldError({ refunds: ['not_equal'] });

        await tx.$executeRaw`SELECT 1 FROM restaurant_branches WHERE id = ${sale.branchId}::uuid FOR UPDATE`;
        const branch = await tx.restaurantBranch.findUniqueOrThrow({
          where: { id: sale.branchId },
          select: { warehouseId: true, nextSaleNumber: true },
        });
        await tx.restaurantBranch.update({
          where: { id: sale.branchId },
          data: { nextSaleNumber: { increment: 1 } },
        });
        const returnId = generateId();
        const taxRate = money(sale.taxRate);
        await tx.storeSale.create({
          data: {
            id: returnId,
            companyId: ctx.companyId,
            branchId: sale.branchId,
            shiftId: shift.id,
            number: branch.nextSaleNumber,
            kind: 'return',
            originalSaleId: id,
            customerId: sale.customerId,
            subtotal: total.toString(),
            total: total.toString(),
            taxRate: taxRate.toString(),
            taxIncluded: vatIncluded(total, taxRate).toString(),
            approvedBy: approver,
            reason: reason.text,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        const lineIds = back.map(() => generateId());
        await tx.storeSaleLine.createMany({
          data: back.map((b, index) => ({
            id: lineIds[index] as string,
            companyId: ctx.companyId,
            saleId: returnId,
            productId: b.line.productId,
            originalLineId: b.line.id,
            nameAr: b.line.nameAr,
            nameEn: b.line.nameEn,
            unit: b.line.unit,
            barcode: b.line.barcode,
            quantity: b.quantity.toString(),
            listPrice: money(b.line.listPrice).toString(),
            unitPrice: money(b.line.unitPrice).toString(),
            lineTotal: b.refund.toString(),
            unitCost: b.line.unitCost === null ? null : money(b.line.unitCost).toString(),
            restock: b.restock,
            sortOrder: index,
            discount: money(b.line.discount)
              .rescale(8)
              .multiply(b.quantity, 'none')
              .divide(quantity(b.line.quantity).rescale(8), 'nearest')
              .rescale(2, 'nearest')
              .toString(),
          })),
        });
        await tx.storeSalePayment.createMany({
          data: refunds.map((r) => ({
            id: generateId(),
            companyId: ctx.companyId,
            saleId: returnId,
            shiftId: shift.id,
            methodId: r.methodId,
            methodKind: r.kind,
            amount: r.amount.negate().toString(),
            createdBy: ctx.userId,
          })),
        });
        // Given back on account: off the customer's balance.
        const toAccount = Decimal.sum(
          refunds.filter((r) => accountIds.has(r.methodId)).map((r) => r.amount),
          2,
        );
        if (toAccount.isPositive() && sale.customerId) {
          await tx.storeCustomerEntry.create({
            data: {
              id: generateId(),
              companyId: ctx.companyId,
              customerId: sale.customerId,
              kind: 'refund',
              amount: toAccount.negate().toString(),
              saleId: returnId,
              shiftId: shift.id,
              createdBy: ctx.userId,
            },
          });
        }
        if (branch.warehouseId) {
          await this.putBack(
            tx,
            ctx,
            id,
            back.map((b) => ({
              productId: b.line.productId,
              quantity: b.quantity,
              unitCost: b.line.unitCost === null ? null : money(b.line.unitCost),
              restock: b.restock,
              warehouseId: branch.warehouseId as string,
              returnId,
            })),
          );
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'SUPERMARKET_SALE_RETURNED',
          entityType: 'store_sale',
          entityId: id,
          newValues: {
            return_id: returnId,
            number: branch.nextSaleNumber,
            total: total.toString(),
            reason: reason.text,
            approved_by: approver,
            damaged: back.filter((b) => !b.restock).length,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        await issueEtaReceipt(tx, ctx.companyId, returnId, 'return');
        return returnId;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const first = await this.tenant(ctx, (tx) =>
        tx.storeSale.findFirst({ where: { clientKey: dto.client_key }, select: { id: true } }),
      );
      if (!first) throw error;
      returnId = first.id;
    }
    return this.getSale(ctx, returnId);
  }

  /**
   * Stock coming back. With `items` null, everything the sale took (a void),
   * at the cost it left at. Otherwise the returned items; a damaged one
   * comes back and is written off at once, so the ledger shows both.
   */
  private async putBack(
    tx: TenantClient,
    ctx: AuthContext,
    saleId: string,
    items:
      | readonly {
          productId: string;
          quantity: Decimal;
          unitCost: Decimal | null;
          restock: boolean;
          warehouseId: string;
          returnId: string;
        }[]
      | null,
  ): Promise<void> {
    let entries: LedgerEntry[];
    if (items === null) {
      const taken = await tx.stockMovement.findMany({
        where: { referenceType: 'store_sale', referenceId: saleId, type: 'sale' },
        select: { productId: true, warehouseId: true, quantity: true, unitCost: true },
        orderBy: { sequence: 'asc' },
      });
      entries = taken.map((m) => ({
        productId: m.productId,
        warehouseId: m.warehouseId,
        type: 'return',
        quantity: quantity(m.quantity).negate(),
        unitCost: m.unitCost === null ? money('0') : money(m.unitCost),
        reason: 'void',
        referenceType: 'store_sale',
        referenceId: saleId,
      }));
    } else {
      const costs = await tx.product.findMany({
        where: { id: { in: items.map((i) => i.productId) } },
        select: { id: true, costPrice: true },
      });
      const cost = new Map(costs.map((c) => [c.id, money(c.costPrice)]));
      entries = items.flatMap((i): LedgerEntry[] => {
        const unitCost = i.unitCost ?? cost.get(i.productId) ?? money('0');
        const back: LedgerEntry = {
          productId: i.productId,
          warehouseId: i.warehouseId,
          type: 'return',
          quantity: i.quantity,
          unitCost,
          referenceType: 'store_sale',
          referenceId: i.returnId,
        };
        if (i.restock) return [back];
        return [
          back,
          {
            productId: i.productId,
            warehouseId: i.warehouseId,
            type: 'damage',
            quantity: i.quantity.negate(),
            unitCost,
            reason: 'damaged_return',
            referenceType: 'store_sale',
            referenceId: i.returnId,
          },
        ];
      });
    }
    if (entries.length === 0) return;
    await this.ledger.lockProducts(
      tx,
      entries.map((e) => e.productId),
    );
    const locked = await this.ledger.lock(
      tx,
      ctx.companyId,
      entries.map((e) => ({ productId: e.productId, warehouseId: e.warehouseId })),
    );
    // A damaged item comes in and goes out at once, so it can never go short.
    await this.ledger.post(tx, ctx.companyId, ctx.userId, locked, entries, new Date(), 'allow');
    // Back into the lots the sale took from; a damaged item is not back on the shelf.
    if (items === null) {
      for (const e of entries)
        await putBackForSale(
          tx,
          ctx.companyId,
          ctx.userId,
          saleId,
          e.productId,
          e.warehouseId,
          null,
          'voided',
        );
    } else {
      for (const i of items.filter((x) => x.restock))
        await putBackForSale(
          tx,
          ctx.companyId,
          ctx.userId,
          saleId,
          i.productId,
          i.warehouseId,
          i.quantity,
          'returned',
        );
    }
  }

  // -------------------------------------------------------------------------
  // The day at a branch
  // -------------------------------------------------------------------------

  day(ctx: AuthContext, query: DayQueryDto): Promise<DayPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sales.view_branch');
      const branchId = await branchFor(tx, access, query.branch_id);
      const branch = await tx.restaurantBranch.findUniqueOrThrow({
        where: { id: branchId },
        select: { id: true, name: true },
      });
      const range = await this.dayRange(tx, ctx, query.date);
      const rows = await tx.restaurantShift.findMany({
        where: { branchId, openedAt: { gte: range.from, lt: range.to } },
        orderBy: { openedAt: 'asc' },
        select: { id: true },
      });
      const shifts = await Promise.all(rows.map((r) => this.tillShift(tx, r.id)));
      const sales = await tx.storeSale.findMany({
        where: { shiftId: { in: rows.map((r) => r.id) } },
        select: { kind: true, status: true, total: true, taxIncluded: true },
      });
      const done = sales.filter((s) => s.kind === 'sale' && s.status === 'completed');
      const returns = sales.filter((s) => s.kind === 'return');
      const sum = (values: readonly { toString(): string }[]): Decimal =>
        Decimal.sum(
          values.map((v) => money(v)),
          2,
        );
      const sold = sum(done.map((s) => s.total));
      const returned = sum(returns.map((s) => s.total));
      const methods = new Map<string, { name: string; kind: PaymentKind; net: Decimal }>();
      for (const shift of shifts) {
        for (const m of shift.by_method) {
          const entry = methods.get(m.method_id) ?? { name: m.name, kind: m.kind, net: money('0') };
          entry.net = entry.net.add(money(m.net));
          methods.set(m.method_id, entry);
        }
      }
      return {
        branch,
        date: query.date,
        all_closed: shifts.every((s) => s.closed_at !== null),
        shifts,
        totals: {
          sales: done.length,
          sold: sold.toString(),
          returns: returns.length,
          returned: returned.toString(),
          voided: sales.filter((s) => s.status === 'voided').length,
          net: sold.subtract(returned).toString(),
          tax_included: sum(done.map((s) => s.taxIncluded))
            .subtract(sum(returns.map((s) => s.taxIncluded)))
            .toString(),
          cash_difference: sum(shifts.map((s) => s.difference ?? '0')).toString(),
        },
        by_method: [...methods.entries()].map(([id, m]) => ({
          method_id: id,
          name: m.name,
          kind: m.kind,
          net: m.net.toString(),
        })),
      };
    });
  }

  private async dayRange(
    tx: TenantClient,
    ctx: AuthContext,
    date: string,
  ): Promise<{ from: Date; to: Date }> {
    const day = parseCalendarDate(date);
    if (!day) throw fieldError({ date: ['invalid'] });
    const company = await tx.company.findUnique({
      where: { id: ctx.companyId },
      select: { timezone: true },
    });
    const zone = company?.timezone ?? 'Africa/Cairo';
    const from = instantAt(day, 0, zone);
    const to = instantAt(day, 24 * 60, zone);
    return { from, to };
  }
}
