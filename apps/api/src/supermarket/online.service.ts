/**
 * 1to1OS Business — supermarket (and shops), phase 4: online orders and
 * delivery, and the owner's morning.
 *
 *   - The owner turns on a branch's order page: a public link, a delivery
 *     fee and the smallest order.
 *   - A customer orders from the page (no account; known by phone) and pays
 *     cash or card on delivery. Prices are the branch's at that moment.
 *   - A picker packs it line by line — picked, swapped after a call, or
 *     missing — and the total follows what was packed.
 *   - A supervisor gives it to one of the store's riders, who takes it out
 *     and marks it delivered (or brings it back).
 *   - At a till, the rider hands in the cash: each delivered order becomes a
 *     sale in that till (stock, receipt number, e-receipt, the drawer), and
 *     the difference between counted and expected cash is kept.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId, lookupOnlineShop, Prisma, withPlatformContext } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { calendarDateIn, instantAt } from '../attendance/zoned-time.js';
import { SystemActorService } from '../attendance/system-actor.service.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import type { PaymentKind } from '../restaurant/payment-rules.js';
import { isStoreActivity } from '../restaurant/restaurant-rules.js';

import { normalizePhone } from './customer-rules.js';
import {
  ACTIVE_STATUSES,
  canMove,
  newShopSlug,
  onlineTotals,
  readyProblem,
  settlementOf,
} from './online-rules.js';
import type { LineState, OnlineStatus, PayKind, PickLine } from './online-rules.js';
import type {
  CancelOnlineDto,
  CoversDto,
  DashboardQueryDto,
  DeliveredDto,
  OnlineOrdersQueryDto,
  OnlineSettingsDto,
  PickLineDto,
  PlaceOrderDto,
  SettleDto,
} from './online.dto.js';
import { loadStorePrices, pricesAt } from './store-prices.js';
import { allows, branchFor, requireOwner, resolveSupermarket } from './supermarket-access.js';
import type { SupermarketAccess } from './supermarket-access.js';
import { money, quantity, quantityProblem } from './supermarket-rules.js';
import type { SupermarketAction } from './supermarket-rules.js';
import { SupermarketService } from './supermarket.service.js';

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface OnlineSettingsPayload {
  readonly branch: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly slug: string | null;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
}

export interface ShopProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly price: string;
  readonly sold_by_weight: boolean;
}

export interface ShopPayload {
  readonly company: string;
  readonly branch: string;
  readonly currency: string;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
  readonly products: readonly ShopProduct[];
}

export interface OnlineLinePayload {
  readonly id: string;
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly quantity: string;
  readonly unit_price: string;
  readonly state: LineState;
  readonly picked_quantity: string | null;
  readonly swap: {
    readonly product_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly unit_price: string;
  } | null;
  readonly charge: string;
}

export interface OnlineOrderPayload {
  readonly id: string;
  readonly number: number;
  readonly status: OnlineStatus;
  readonly branch: { readonly id: string; readonly name: string };
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string };
  readonly address: string;
  readonly note: string | null;
  readonly payment: PayKind;
  readonly paid_by: PayKind | null;
  readonly subtotal: string;
  readonly delivery_fee: string;
  readonly total: string;
  readonly picker: { readonly id: string; readonly name: string } | null;
  readonly rider: { readonly id: string; readonly name: string } | null;
  readonly sale: { readonly id: string; readonly number: number } | null;
  readonly cancel_reason: string | null;
  readonly placed_at: string;
  readonly picking_at: string | null;
  readonly ready_at: string | null;
  readonly out_at: string | null;
  readonly delivered_at: string | null;
  readonly settled_at: string | null;
  readonly cancelled_at: string | null;
  readonly lines: readonly OnlineLinePayload[];
}

/** What the customer sees when they follow their order: no staff, no internal ids. */
export interface TrackingPayload {
  readonly number: number;
  readonly status: OnlineStatus;
  readonly branch: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly subtotal: string;
  readonly delivery_fee: string;
  readonly total: string;
  readonly payment: PayKind;
  readonly placed_at: string;
  readonly lines: readonly {
    readonly name_ar: string;
    readonly name_en: string;
    readonly quantity: string;
    readonly state: LineState;
    readonly swap: { readonly name_ar: string; readonly name_en: string } | null;
    readonly charge: string;
  }[];
}

export interface RiderPayload {
  readonly id: string;
  readonly name: string;
  readonly out: number;
}

export interface SettlementPreview {
  readonly rider: { readonly id: string; readonly name: string };
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly total: string;
    readonly paid_by: PayKind;
    readonly delivered_at: string | null;
  }[];
  readonly expected_cash: string;
  readonly card_total: string;
}

export interface SettlementPayload extends SettlementPreview {
  readonly id: string;
  readonly counted_cash: string;
  readonly difference: string;
  readonly sales: readonly { readonly id: string; readonly number: number }[];
}

export interface BranchDay {
  readonly branch: { readonly id: string; readonly name: string };
  readonly sales: string;
  readonly baskets: number;
  readonly average: string;
  readonly margin_percent: string | null;
  readonly online_sales: string;
  readonly online_orders: number;
  readonly cash_difference: string;
  readonly waste: string;
  readonly near_expiry: number;
  readonly below_minimum: number;
}

export interface DashboardPayload {
  readonly date: string;
  readonly totals: Omit<BranchDay, 'branch'>;
  readonly branches: readonly BranchDay[];
  readonly attention: {
    readonly tills_with_difference: number;
    readonly lots_expiring: number;
    readonly below_minimum: number;
    readonly late_deliveries: number;
    readonly riders_unsettled: number;
    readonly orders_waiting: number;
  };
}

// ---------------------------------------------------------------------------

const ORDER_INCLUDE = {
  branch: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true, phone: true } },
  picker: { select: { id: true, displayName: true, email: true } },
  rider: { select: { id: true, firstName: true, lastName: true } },
  sale: { select: { id: true, number: true } },
  lines: { orderBy: { sortOrder: 'asc' } },
} as const satisfies Prisma.StoreOnlineOrderInclude;
type OrderRow = Prisma.StoreOnlineOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type LineRow = OrderRow['lines'][number];

function pickLineOf(l: LineRow): PickLine {
  return {
    state: l.state as LineState,
    quantity: quantity(l.quantity),
    unitPrice: money(l.unitPrice),
    pickedQuantity: l.pickedQuantity === null ? null : quantity(l.pickedQuantity),
    swapUnitPrice: l.swapUnitPrice === null ? null : money(l.swapUnitPrice),
  };
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

function linePayload(l: LineRow): OnlineLinePayload {
  return {
    id: l.id,
    product_id: l.productId,
    name_ar: l.nameAr,
    name_en: l.nameEn,
    unit: l.unit,
    quantity: quantity(l.quantity).toString(),
    unit_price: money(l.unitPrice).toString(),
    state: l.state as LineState,
    picked_quantity: l.pickedQuantity === null ? null : quantity(l.pickedQuantity).toString(),
    swap:
      l.swapProductId && l.swapNameAr !== null && l.swapNameEn !== null && l.swapUnitPrice !== null
        ? {
            product_id: l.swapProductId,
            name_ar: l.swapNameAr,
            name_en: l.swapNameEn,
            unit_price: money(l.swapUnitPrice).toString(),
          }
        : null,
    charge: onlineTotals([pickLineOf(l)], money('0')).subtotal.toString(),
  };
}

function orderPayload(row: OrderRow): OnlineOrderPayload {
  return {
    id: row.id,
    number: row.number,
    status: row.status as OnlineStatus,
    branch: row.branch,
    customer: row.customer,
    address: row.address,
    note: row.note,
    payment: row.payment as PayKind,
    paid_by: (row.paidBy as PayKind | null) ?? null,
    subtotal: money(row.subtotal).toString(),
    delivery_fee: money(row.deliveryFee).toString(),
    total: money(row.total).toString(),
    picker: row.picker
      ? { id: row.picker.id, name: row.picker.displayName ?? row.picker.email }
      : null,
    rider: row.rider
      ? { id: row.rider.id, name: `${row.rider.firstName} ${row.rider.lastName}`.trim() }
      : null,
    sale: row.sale,
    cancel_reason: row.cancelReason,
    placed_at: row.placedAt.toISOString(),
    picking_at: iso(row.pickingAt),
    ready_at: iso(row.readyAt),
    out_at: iso(row.outAt),
    delivered_at: iso(row.deliveredAt),
    settled_at: iso(row.settledAt),
    cancelled_at: iso(row.cancelledAt),
    lines: row.lines.map(linePayload),
  };
}

function badState(): AppException {
  return new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
}

function forbidden(): AppException {
  return new AppException(ERROR_CODES.FORBIDDEN, 403);
}

function requireAny(access: SupermarketAccess, ...actions: SupermarketAction[]): void {
  if (!access.enabled) throw notFound();
  if (!actions.some((a) => allows(access, a))) throw forbidden();
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Public requests per IP and per phone, per hour. */
const PLACE_PER_IP = 20;
const PLACE_PER_PHONE = 8;
const SHOP_PRODUCTS_MAX = 400;

@Injectable()
export class OnlineService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(SupermarketService) private readonly store: SupermarketService,
    @Inject(SystemActorService) private readonly system: SystemActorService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Settings (owner)
  // -------------------------------------------------------------------------

  private async settingsPayloads(tx: TenantClient): Promise<OnlineSettingsPayload[]> {
    const branches = await tx.restaurantBranch.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, online: true },
    });
    return branches.map((b) => ({
      branch: { id: b.id, name: b.name },
      enabled: b.online?.enabled ?? false,
      slug: b.online?.slug ?? null,
      delivery_fee: money(b.online?.deliveryFee ?? '0').toString(),
      min_order: money(b.online?.minOrder ?? '0').toString(),
      note: b.online?.note ?? null,
    }));
  }

  settings(ctx: AuthContext): Promise<OnlineSettingsPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      return this.settingsPayloads(tx);
    });
  }

  saveSettings(
    ctx: AuthContext,
    branchId: string,
    dto: OnlineSettingsDto,
    origin: RequestOrigin,
  ): Promise<OnlineSettingsPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      const branch = await tx.restaurantBranch.findFirst({
        where: { id: branchId, archivedAt: null },
        select: { id: true, warehouseId: true },
      });
      if (!branch) throw notFound();
      // A page sells from the branch's warehouse.
      if (dto.enabled && !branch.warehouseId) throw fieldError({ enabled: ['warehouse_required'] });
      const data = {
        enabled: dto.enabled,
        deliveryFee: money(dto.delivery_fee).toString(),
        minOrder: money(dto.min_order).toString(),
        note: dto.note?.trim() || null,
        updatedAt: new Date(),
      };
      const before = await tx.storeOnlineSettings.findUnique({ where: { branchId } });
      if (before) await tx.storeOnlineSettings.update({ where: { branchId }, data });
      else
        await tx.storeOnlineSettings.create({
          data: { branchId, companyId: ctx.companyId, slug: newShopSlug(), ...data },
        });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ONLINE_SETTINGS_CHANGED',
        entityType: 'restaurant_branch',
        entityId: branchId,
        ...(before
          ? {
              oldValues: {
                enabled: before.enabled,
                delivery_fee: money(before.deliveryFee).toString(),
                min_order: money(before.minOrder).toString(),
              },
            }
          : {}),
        newValues: {
          enabled: data.enabled,
          delivery_fee: data.deliveryFee,
          min_order: data.minOrder,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.settingsPayloads(tx);
    });
  }

  // -------------------------------------------------------------------------
  // The public page (no session)
  // -------------------------------------------------------------------------

  private async onShop<T>(
    slug: string,
    fn: (tx: TenantClient, found: { companyId: string; branchId: string }) => Promise<T>,
  ): Promise<T> {
    const found = await withPlatformContext(this.prisma, (tx) => lookupOnlineShop(tx, slug));
    if (!found) throw notFound();
    return this.audit.withTenant(found.companyId, async (tx) => {
      // A restaurant's page shows its menu (restaurant/online.service.ts), not shelves.
      const company = await tx.company.findUniqueOrThrow({
        where: { id: found.companyId },
        select: { businessActivity: true },
      });
      if (!isStoreActivity(company.businessActivity)) throw notFound();
      return fn(tx, found);
    });
  }

  /** The branch's products that are in stock, at its prices now. */
  private async shopProducts(
    tx: TenantClient,
    branchId: string,
    warehouseId: string,
    q: string | undefined,
    ids?: readonly string[],
  ): Promise<ShopProduct[]> {
    const text = q?.trim() ?? '';
    const stock = await tx.productStock.findMany({
      where: {
        warehouseId,
        quantity: { gt: 0 },
        product: {
          deletedAt: null,
          status: 'active',
          ...(ids ? { id: { in: [...ids] } } : {}),
          ...(text
            ? {
                OR: [
                  { nameEn: { contains: text, mode: 'insensitive' } },
                  { nameAr: { contains: text } },
                ],
              }
            : {}),
        },
      },
      select: {
        product: {
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            unit: true,
            sellingPrice: true,
            soldByWeight: true,
          },
        },
      },
      orderBy: { product: { nameEn: 'asc' } },
      take: SHOP_PRODUCTS_MAX,
    });
    const products = stock.map((s) => s.product);
    const now = new Date();
    const prices = pricesAt(
      products.map((p) => ({ id: p.id, base: money(p.sellingPrice) })),
      await loadStorePrices(
        tx,
        branchId,
        products.map((p) => p.id),
        now,
      ),
      branchId,
      now,
    );
    return products
      .map((p) => ({
        id: p.id,
        name_ar: p.nameAr,
        name_en: p.nameEn,
        unit: p.unit,
        price: (prices.get(p.id)?.price ?? money(p.sellingPrice)).toString(),
        sold_by_weight: p.soldByWeight,
      }))
      .filter((p) => money(p.price).isPositive());
  }

  shop(slug: string, q?: string): Promise<ShopPayload> {
    return this.onShop(slug, async (tx, found) => {
      const branch = await tx.restaurantBranch.findUniqueOrThrow({
        where: { id: found.branchId },
        select: { name: true, warehouseId: true, online: true, company: true },
      });
      if (!branch.warehouseId || !branch.online) throw notFound();
      return {
        company: branch.company.name,
        branch: branch.name,
        currency: branch.company.currency,
        delivery_fee: money(branch.online.deliveryFee).toString(),
        min_order: money(branch.online.minOrder).toString(),
        note: branch.online.note,
        products: await this.shopProducts(tx, found.branchId, branch.warehouseId, q),
      };
    });
  }

  async place(
    slug: string,
    dto: PlaceOrderDto,
    origin: RequestOrigin,
  ): Promise<TrackingPayload & { id: string }> {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw fieldError({ phone: ['invalid'] });
    for (const [key, max] of [
      [`online:place:ip:${origin.ipAddress ?? 'unknown'}`, PLACE_PER_IP],
      [`online:place:phone:${phone}`, PLACE_PER_PHONE],
    ] as const) {
      const limit = await this.limits.consume(key, max, 3600);
      if (!limit.allowed) throw new AppException(ERROR_CODES.RATE_LIMITED, 429);
    }
    try {
      return await this.onShop(slug, async (tx, found) => {
        const seen = await tx.storeOnlineOrder.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        });
        if (seen) return this.tracking(tx, seen.id);
        // The page's counter is taken under a row lock, so order numbers never repeat.
        await tx.$executeRaw`SELECT 1 FROM store_online_settings WHERE branch_id = ${found.branchId}::uuid FOR UPDATE`;
        const settings = await tx.storeOnlineSettings.findUniqueOrThrow({
          where: { branchId: found.branchId },
        });
        const branch = await tx.restaurantBranch.findUniqueOrThrow({
          where: { id: found.branchId },
          select: { warehouseId: true },
        });
        if (!settings.enabled || !branch.warehouseId) throw notFound();
        const ids = [...new Set(dto.lines.map((l) => l.product_id))];
        const available = new Map(
          (await this.shopProducts(tx, found.branchId, branch.warehouseId, undefined, ids)).map(
            (p) => [p.id, p],
          ),
        );
        const lines = dto.lines.map((line, index) => {
          const at = `lines.${String(index)}`;
          const product = available.get(line.product_id);
          if (!product) throw fieldError({ [`${at}.product_id`]: ['not_found'] });
          const q = quantity(line.quantity);
          const problem = quantityProblem(q, product.sold_by_weight);
          if (problem) throw fieldError({ [`${at}.quantity`]: [problem] });
          return { product, quantity: q, unitPrice: money(product.price) };
        });
        const totals = onlineTotals(
          lines.map((l) => ({
            state: 'waiting',
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            pickedQuantity: null,
            swapUnitPrice: null,
          })),
          money(settings.deliveryFee),
        );
        if (totals.subtotal.compare(money(settings.minOrder)) < 0)
          throw fieldError({ lines: ['too_small'] });

        const actor = await this.system.resolve(tx, found.companyId);
        // The customer: the company's one list, by phone.
        let customer = await tx.storeCustomer.findFirst({
          where: { phone },
          select: { id: true, archivedAt: true },
        });
        if (!customer) {
          customer = await tx.storeCustomer.create({
            data: {
              id: generateId(),
              companyId: found.companyId,
              phone,
              name: dto.name.trim(),
              createdBy: actor,
            },
            select: { id: true, archivedAt: true },
          });
        }
        const id = generateId();
        await tx.storeOnlineSettings.update({
          where: { branchId: found.branchId },
          data: { nextNumber: { increment: 1 } },
        });
        await tx.storeOnlineOrder.create({
          data: {
            id,
            companyId: found.companyId,
            branchId: found.branchId,
            number: settings.nextNumber,
            customerId: customer.id,
            customerName: dto.name.trim(),
            phone,
            address: dto.address.trim(),
            note: dto.note?.trim() || null,
            payment: dto.payment,
            subtotal: totals.subtotal.toString(),
            deliveryFee: totals.deliveryFee.toString(),
            total: totals.total.toString(),
            clientKey: dto.client_key,
          },
        });
        await tx.storeOnlineOrderLine.createMany({
          data: lines.map((l, index) => ({
            id: generateId(),
            companyId: found.companyId,
            orderId: id,
            productId: l.product.id,
            nameAr: l.product.name_ar,
            nameEn: l.product.name_en,
            unit: l.product.unit,
            quantity: l.quantity.toString(),
            unitPrice: l.unitPrice.toString(),
            sortOrder: index,
          })),
        });
        await this.audit.record(tx, {
          companyId: found.companyId,
          userId: actor,
          action: 'ONLINE_ORDER_PLACED',
          entityType: 'store_online_order',
          entityId: id,
          newValues: {
            branch_id: found.branchId,
            number: settings.nextNumber,
            total: totals.total.toString(),
            lines: lines.length,
            payment: dto.payment,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.tracking(tx, id);
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // The same form sent twice at once: the key kept one order.
      return this.onShop(slug, async (tx) => {
        const first = await tx.storeOnlineOrder.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        });
        if (!first) throw error;
        return this.tracking(tx, first.id);
      });
    }
  }

  private async tracking(tx: TenantClient, id: string): Promise<TrackingPayload & { id: string }> {
    const row = await tx.storeOnlineOrder.findUniqueOrThrow({
      where: { id },
      include: ORDER_INCLUDE,
    });
    const company = await tx.company.findUniqueOrThrow({
      where: { id: row.companyId },
      select: { currency: true, timezone: true },
    });
    return {
      id: row.id,
      number: row.number,
      status: row.status as OnlineStatus,
      branch: row.branch.name,
      currency: company.currency,
      time_zone: company.timezone,
      subtotal: money(row.subtotal).toString(),
      delivery_fee: money(row.deliveryFee).toString(),
      total: money(row.total).toString(),
      payment: row.payment as PayKind,
      placed_at: row.placedAt.toISOString(),
      lines: row.lines.map((l) => {
        const p = linePayload(l);
        return {
          name_ar: p.name_ar,
          name_en: p.name_en,
          quantity: p.picked_quantity ?? p.quantity,
          state: p.state,
          swap: p.swap ? { name_ar: p.swap.name_ar, name_en: p.swap.name_en } : null,
          charge: p.charge,
        };
      }),
    };
  }

  /** The customer follows their order by its id (unguessable), on the branch's own page only. */
  track(slug: string, id: string): Promise<TrackingPayload & { id: string }> {
    return this.onShop(slug, async (tx, found) => {
      const row = await tx.storeOnlineOrder.findFirst({
        where: { id, branchId: found.branchId },
        select: { id: true },
      });
      if (!row) throw notFound();
      return this.tracking(tx, row.id);
    });
  }

  // -------------------------------------------------------------------------
  // The branch: the board, picking, riders
  // -------------------------------------------------------------------------

  private async load(tx: TenantClient, id: string): Promise<OnlineOrderPayload> {
    const row = await tx.storeOnlineOrder.findUniqueOrThrow({
      where: { id },
      include: ORDER_INCLUDE,
    });
    return orderPayload(row);
  }

  /** An order the caller may work on: the owner's anywhere; staff's in their branches. */
  private async lockOrder(
    tx: TenantClient,
    access: SupermarketAccess,
    id: string,
  ): Promise<OrderRow> {
    await tx.$executeRaw`SELECT 1 FROM store_online_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.storeOnlineOrder.findFirst({
      where: {
        id,
        ...(access.owner ? {} : { branchId: { in: [...access.base.branchIds] } }),
      },
      include: ORDER_INCLUDE,
    });
    if (!row) throw notFound();
    return row;
  }

  private async changed(
    tx: TenantClient,
    ctx: AuthContext,
    row: { id: string; status: string; number: number },
    to: string,
    extra: Prisma.InputJsonObject = {},
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action: 'ONLINE_ORDER_CHANGED',
      entityType: 'store_online_order',
      entityId: row.id,
      oldValues: { status: row.status },
      newValues: { status: to, number: row.number, ...extra },
    });
  }

  list(ctx: AuthContext, query: OnlineOrdersQueryDto): Promise<OnlineOrderPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.pick', 'online.manage', 'online.deliver', 'online.settle');
      if (query.view === 'mine') {
        // The rider's run: what is given to them and not yet handed in.
        if (!ctx.callerEmployeeId) return [];
        const rows = await tx.storeOnlineOrder.findMany({
          where: {
            riderId: ctx.callerEmployeeId,
            status: { in: ['ready', 'out_for_delivery', 'delivered'] },
          },
          include: ORDER_INCLUDE,
          orderBy: { placedAt: 'asc' },
          take: 100,
        });
        return rows.map(orderPayload);
      }
      const branchId = await branchFor(tx, access, query.branch_id);
      const rows = await tx.storeOnlineOrder.findMany({
        where: {
          branchId,
          status:
            query.view === 'active'
              ? { in: [...ACTIVE_STATUSES] }
              : { in: ['settled', 'cancelled'] },
        },
        include: ORDER_INCLUDE,
        orderBy: { placedAt: query.view === 'active' ? 'asc' : 'desc' },
        take: query.view === 'active' ? 200 : 100,
      });
      return rows.map(orderPayload);
    });
  }

  get(ctx: AuthContext, id: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.pick', 'online.manage', 'online.deliver', 'online.settle');
      const row = await tx.storeOnlineOrder.findFirst({
        where: {
          id,
          ...(access.owner ? {} : { branchId: { in: [...access.base.branchIds] } }),
          ...(!access.owner &&
          !allows(access, 'online.pick') &&
          !allows(access, 'online.manage') &&
          !allows(access, 'online.settle')
            ? { riderId: ctx.callerEmployeeId ?? '' }
            : {}),
        },
        include: ORDER_INCLUDE,
      });
      if (!row) throw notFound();
      return orderPayload(row);
    });
  }

  startPicking(ctx: AuthContext, id: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.pick');
      const row = await this.lockOrder(tx, access, id);
      // Starting again (back from ready) keeps who picks it.
      if (row.status === 'picking' && row.pickerId === ctx.userId) return orderPayload(row);
      if (!canMove(row.status, 'picking')) throw badState();
      await tx.storeOnlineOrder.update({
        where: { id },
        data: {
          status: 'picking',
          pickerId: ctx.userId,
          pickingAt: row.pickingAt ?? new Date(),
          updatedAt: new Date(),
        },
      });
      await this.changed(tx, ctx, row, 'picking');
      return this.load(tx, id);
    });
  }

  pickLine(
    ctx: AuthContext,
    id: string,
    lineId: string,
    dto: PickLineDto,
  ): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.pick');
      const row = await this.lockOrder(tx, access, id);
      if (row.status !== 'picking') throw badState();
      const line = row.lines.find((l) => l.id === lineId);
      if (!line) throw notFound();
      const q = quantity(dto.quantity);
      const swapping = dto.product_id !== undefined && dto.product_id !== line.productId;
      let data: Prisma.StoreOnlineOrderLineUpdateInput;
      if (!q.isPositive()) {
        data = {
          state: 'missing',
          pickedQuantity: '0',
          swap: { disconnect: true },
          swapNameAr: null,
          swapNameEn: null,
          swapUnitPrice: null,
        };
      } else if (swapping) {
        const branch = await tx.restaurantBranch.findUniqueOrThrow({
          where: { id: row.branchId },
          select: { warehouseId: true },
        });
        const [product] = branch.warehouseId
          ? await this.shopProducts(tx, row.branchId, branch.warehouseId, undefined, [
              dto.product_id ?? '',
            ])
          : [];
        if (!product) throw fieldError({ product_id: ['not_found'] });
        const problem = quantityProblem(q, product.sold_by_weight);
        if (problem) throw fieldError({ quantity: [problem] });
        data = {
          state: 'swapped',
          pickedQuantity: q.toString(),
          swap: { connect: { id: product.id } },
          swapNameAr: product.name_ar,
          swapNameEn: product.name_en,
          swapUnitPrice: product.price,
        };
      } else {
        const product = await tx.product.findUniqueOrThrow({
          where: { id: line.productId },
          select: { soldByWeight: true },
        });
        const problem = quantityProblem(q, product.soldByWeight);
        if (problem) throw fieldError({ quantity: [problem] });
        data = {
          state: 'picked',
          pickedQuantity: q.toString(),
          swap: { disconnect: true },
          swapNameAr: null,
          swapNameEn: null,
          swapUnitPrice: null,
        };
      }
      await tx.storeOnlineOrderLine.update({ where: { id: lineId }, data });
      // The total follows the picking as it happens, so the picker sees what the customer will pay.
      const lines = await tx.storeOnlineOrderLine.findMany({ where: { orderId: id } });
      const totals = onlineTotals(
        lines.map(pickLineOf),
        money(row.deliveryFee).isPositive()
          ? money(row.deliveryFee)
          : await this.feeOf(tx, row.branchId),
      );
      await tx.storeOnlineOrder.update({
        where: { id },
        data: {
          subtotal: totals.subtotal.toString(),
          deliveryFee: totals.deliveryFee.toString(),
          total: totals.total.toString(),
          updatedAt: new Date(),
        },
      });
      return this.load(tx, id);
    });
  }

  /** The branch's delivery fee now (for an order whose fee fell to 0 when everything was missing). */
  private async feeOf(tx: TenantClient, branchId: string): Promise<Decimal> {
    const settings = await tx.storeOnlineSettings.findUnique({
      where: { branchId },
      select: { deliveryFee: true },
    });
    return money(settings?.deliveryFee ?? '0');
  }

  ready(ctx: AuthContext, id: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.pick');
      const row = await this.lockOrder(tx, access, id);
      if (!canMove(row.status, 'ready') || row.status !== 'picking') throw badState();
      const lines = row.lines.map(pickLineOf);
      const problem = readyProblem(lines);
      if (problem) throw fieldError({ lines: [problem] });
      // The fee agreed when the order was placed stands.
      const fee = money(row.deliveryFee).isPositive()
        ? money(row.deliveryFee)
        : await this.feeOf(tx, row.branchId);
      const totals = onlineTotals(lines, fee);
      await tx.storeOnlineOrder.update({
        where: { id },
        data: {
          status: 'ready',
          readyAt: new Date(),
          subtotal: totals.subtotal.toString(),
          deliveryFee: totals.deliveryFee.toString(),
          total: totals.total.toString(),
          updatedAt: new Date(),
        },
      });
      await this.changed(tx, ctx, row, 'ready', { total: totals.total.toString() });
      return this.load(tx, id);
    });
  }

  /** The riders who may take this branch's orders: its own and those who cover it. */
  riders(ctx: AuthContext, branchId: string | undefined): Promise<RiderPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      // Who gives orders out, and who takes a rider's cash at the till.
      requireAny(access, 'online.manage', 'online.settle');
      const branch = await branchFor(tx, access, branchId);
      return this.ridersOf(tx, branch);
    });
  }

  private async ridersOf(tx: TenantClient, branchId: string): Promise<RiderPayload[]> {
    const staff = await tx.restaurantStaff.findMany({
      where: {
        role: 'delivery',
        active: true,
        employee: { status: 'active', deletedAt: null },
        OR: [{ branchId }, { employee: { branchCovers: { some: { branchId } } } }],
      },
      select: { employee: { select: { id: true, firstName: true, lastName: true } } },
    });
    const out = await tx.storeOnlineOrder.groupBy({
      by: ['riderId'],
      where: { status: 'out_for_delivery', riderId: { in: staff.map((s) => s.employee.id) } },
      _count: { _all: true },
    });
    const counts = new Map(out.map((o) => [o.riderId, o._count._all]));
    return staff
      .map((s) => ({
        id: s.employee.id,
        name: `${s.employee.firstName} ${s.employee.lastName}`.trim(),
        out: counts.get(s.employee.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  assign(ctx: AuthContext, id: string, riderId: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.manage');
      const row = await this.lockOrder(tx, access, id);
      if (row.status !== 'ready') throw badState();
      const riders = await this.ridersOf(tx, row.branchId);
      if (!riders.some((r) => r.id === riderId)) throw fieldError({ rider_id: ['invalid'] });
      await tx.storeOnlineOrder.update({
        where: { id },
        data: { riderId, updatedAt: new Date() },
      });
      await this.changed(tx, ctx, row, row.status, { rider_id: riderId });
      return this.load(tx, id);
    });
  }

  /** The assigned rider, or someone who runs the branch's orders. */
  private requireRiderOrManager(access: SupermarketAccess, ctx: AuthContext, row: OrderRow): void {
    if (allows(access, 'online.manage')) return;
    if (
      allows(access, 'online.deliver') &&
      row.riderId !== null &&
      row.riderId === ctx.callerEmployeeId
    )
      return;
    throw forbidden();
  }

  out(ctx: AuthContext, id: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.manage', 'online.deliver');
      const row = await this.lockOrder(tx, access, id);
      this.requireRiderOrManager(access, ctx, row);
      if (!canMove(row.status, 'out_for_delivery')) throw badState();
      if (!row.riderId) throw fieldError({ rider_id: ['required'] });
      await tx.storeOnlineOrder.update({
        where: { id },
        data: { status: 'out_for_delivery', outAt: new Date(), updatedAt: new Date() },
      });
      await this.changed(tx, ctx, row, 'out_for_delivery');
      return this.load(tx, id);
    });
  }

  delivered(ctx: AuthContext, id: string, dto: DeliveredDto): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.manage', 'online.deliver');
      const row = await this.lockOrder(tx, access, id);
      this.requireRiderOrManager(access, ctx, row);
      if (!canMove(row.status, 'delivered')) throw badState();
      if (dto.paid_by === 'card') {
        const card = await tx.restaurantPaymentMethod.findFirst({
          where: { kind: 'card', active: true, onAccount: false },
          select: { id: true },
        });
        if (!card) throw fieldError({ paid_by: ['not_allowed'] });
      }
      await tx.storeOnlineOrder.update({
        where: { id },
        data: {
          status: 'delivered',
          paidBy: dto.paid_by,
          deliveredAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await this.changed(tx, ctx, row, 'delivered', { paid_by: dto.paid_by });
      return this.load(tx, id);
    });
  }

  /** Not delivered (nobody home): the rider brings it back to the branch. */
  back(ctx: AuthContext, id: string): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.manage', 'online.deliver');
      const row = await this.lockOrder(tx, access, id);
      this.requireRiderOrManager(access, ctx, row);
      if (row.status !== 'out_for_delivery') throw badState();
      await tx.storeOnlineOrder.update({
        where: { id },
        data: { status: 'ready', outAt: null, updatedAt: new Date() },
      });
      await this.changed(tx, ctx, row, 'ready', { back: true });
      return this.load(tx, id);
    });
  }

  cancel(
    ctx: AuthContext,
    id: string,
    dto: CancelOnlineDto,
    origin: RequestOrigin,
  ): Promise<OnlineOrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.manage');
      const row = await this.lockOrder(tx, access, id);
      if (!canMove(row.status, 'cancelled')) throw badState();
      await tx.storeOnlineOrder.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelReason: dto.reason.trim(),
          updatedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ONLINE_ORDER_CANCELLED',
        entityType: 'store_online_order',
        entityId: id,
        oldValues: { status: row.status },
        newValues: { status: 'cancelled', reason: dto.reason.trim(), number: row.number },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.load(tx, id);
    });
  }

  // -------------------------------------------------------------------------
  // Riders hand in the cash
  // -------------------------------------------------------------------------

  private async tillOf(
    tx: TenantClient,
    ctx: AuthContext,
  ): Promise<{ id: string; branchId: string }> {
    const shift = await tx.restaurantShift.findFirst({
      where: { userId: ctx.userId, closedAt: null },
      select: { id: true, branchId: true },
    });
    if (!shift) throw new AppException(ERROR_CODES.SHIFT_REQUIRED, 409);
    return shift;
  }

  private async preview(
    tx: TenantClient,
    branchId: string,
    riderId: string,
  ): Promise<SettlementPreview & { rows: OrderRow[] }> {
    const rider = await tx.employee.findFirst({
      where: { id: riderId },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!rider) throw notFound();
    const rows = await tx.storeOnlineOrder.findMany({
      where: { branchId, riderId, status: 'delivered' },
      include: ORDER_INCLUDE,
      orderBy: { deliveredAt: 'asc' },
    });
    const s = settlementOf(
      rows.map((r) => ({ total: money(r.total), paidBy: (r.paidBy ?? 'cash') as PayKind })),
    );
    return {
      rider: { id: rider.id, name: `${rider.firstName} ${rider.lastName}`.trim() },
      orders: rows.map((r) => ({
        id: r.id,
        number: r.number,
        total: money(r.total).toString(),
        paid_by: (r.paidBy ?? 'cash') as PayKind,
        delivered_at: iso(r.deliveredAt),
      })),
      expected_cash: s.expectedCash.toString(),
      card_total: s.cardTotal.toString(),
      rows,
    };
  }

  settlementPreview(ctx: AuthContext, riderId: string): Promise<SettlementPreview> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'online.settle');
      const till = await this.tillOf(tx, ctx);
      const { rows: _rows, ...out } = await this.preview(tx, till.branchId, riderId);
      return out;
    });
  }

  async settle(
    ctx: AuthContext,
    dto: SettleDto,
    origin: RequestOrigin,
  ): Promise<SettlementPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveSupermarket(tx, ctx);
        requireAny(access, 'online.settle');
        const seen = await tx.storeRiderSettlement.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        });
        if (seen) return this.settlementPayload(tx, seen.id);
        const till = await this.tillOf(tx, ctx);
        // The branch's receipt counter is taken under its row lock (and the orders under theirs).
        await tx.$executeRaw`SELECT 1 FROM restaurant_branches WHERE id = ${till.branchId}::uuid FOR UPDATE`;
        await tx.$executeRaw`SELECT 1 FROM store_online_orders WHERE branch_id = ${till.branchId}::uuid AND rider_id = ${dto.rider_id}::uuid AND status = 'delivered' FOR UPDATE`;
        const preview = await this.preview(tx, till.branchId, dto.rider_id);
        if (preview.rows.length === 0) throw fieldError({ rider_id: ['empty'] });
        const counted = money(dto.counted_cash);
        const difference = counted.subtract(money(preview.expected_cash));
        if (!difference.isZero() && !dto.note?.trim()) throw fieldError({ note: ['required'] });
        const methods = await tx.restaurantPaymentMethod.findMany({
          where: { active: true, onAccount: false, kind: { in: ['cash', 'card'] } },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, kind: true },
        });
        const methodFor = (kind: PayKind): { id: string; kind: PaymentKind } => {
          const m = methods.find((x) => x.kind === kind);
          if (!m) throw fieldError({ rider_id: ['not_allowed'] });
          return m;
        };
        const settlementId = generateId();
        await tx.storeRiderSettlement.create({
          data: {
            id: settlementId,
            companyId: ctx.companyId,
            branchId: till.branchId,
            riderId: dto.rider_id,
            shiftId: till.id,
            orders: preview.rows.length,
            expectedCash: preview.expected_cash,
            countedCash: counted.toString(),
            cardTotal: preview.card_total,
            note: dto.note?.trim() || null,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        const now = new Date();
        for (const row of preview.rows) {
          const lines = row.lines
            .filter((l) => l.state !== 'missing')
            .map((l) => {
              const swapped = l.state === 'swapped' && l.swapProductId !== null;
              return {
                productId: swapped ? (l.swapProductId ?? l.productId) : l.productId,
                nameAr: swapped ? (l.swapNameAr ?? l.nameAr) : l.nameAr,
                nameEn: swapped ? (l.swapNameEn ?? l.nameEn) : l.nameEn,
                unit: l.unit,
                quantity: quantity(l.pickedQuantity ?? l.quantity),
                unitPrice: money(swapped ? (l.swapUnitPrice ?? l.unitPrice) : l.unitPrice),
              };
            });
          const sale = await this.store.recordOnlineSale(tx, ctx, {
            branchId: till.branchId,
            shiftId: till.id,
            customerId: row.customerId,
            clientKey: `online-${row.id}`,
            deliveryFee: money(row.deliveryFee),
            method: methodFor((row.paidBy ?? 'cash') as PayKind),
            soldAt: row.deliveredAt ?? now,
            lines,
          });
          await tx.storeOnlineOrder.update({
            where: { id: row.id },
            data: {
              status: 'settled',
              saleId: sale.id,
              settlementId,
              settledAt: now,
              updatedAt: now,
            },
          });
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'ONLINE_RIDER_SETTLED',
          entityType: 'store_rider_settlement',
          entityId: settlementId,
          newValues: {
            rider_id: dto.rider_id,
            orders: preview.rows.length,
            expected_cash: preview.expected_cash,
            counted_cash: counted.toString(),
            difference: difference.toString(),
            card_total: preview.card_total,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.settlementPayload(tx, settlementId);
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const first = await this.tenant(ctx, (tx) =>
        tx.storeRiderSettlement.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        }),
      );
      if (!first) throw error;
      return this.tenant(ctx, (tx) => this.settlementPayload(tx, first.id));
    }
  }

  private async settlementPayload(tx: TenantClient, id: string): Promise<SettlementPayload> {
    const row = await tx.storeRiderSettlement.findUniqueOrThrow({
      where: { id },
      include: {
        rider: { select: { id: true, firstName: true, lastName: true } },
        onlineOrders: {
          orderBy: { number: 'asc' },
          select: {
            id: true,
            number: true,
            total: true,
            paidBy: true,
            deliveredAt: true,
            sale: { select: { id: true, number: true } },
          },
        },
      },
    });
    return {
      id: row.id,
      rider: { id: row.rider.id, name: `${row.rider.firstName} ${row.rider.lastName}`.trim() },
      orders: row.onlineOrders.map((o) => ({
        id: o.id,
        number: o.number,
        total: money(o.total).toString(),
        paid_by: (o.paidBy ?? 'cash') as PayKind,
        delivered_at: iso(o.deliveredAt),
      })),
      expected_cash: money(row.expectedCash).toString(),
      card_total: money(row.cardTotal).toString(),
      counted_cash: money(row.countedCash).toString(),
      difference: money(row.countedCash).subtract(money(row.expectedCash)).toString(),
      sales: row.onlineOrders.flatMap((o) => (o.sale ? [o.sale] : [])),
    };
  }

  // -------------------------------------------------------------------------
  // Staff across branches (owner)
  // -------------------------------------------------------------------------

  covers(ctx: AuthContext): Promise<Record<string, string[]>> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      const rows = await tx.staffBranchCover.findMany({
        select: { employeeId: true, branchId: true },
      });
      const out: Record<string, string[]> = {};
      for (const r of rows) (out[r.employeeId] ??= []).push(r.branchId);
      return out;
    });
  }

  setCovers(
    ctx: AuthContext,
    employeeId: string,
    dto: CoversDto,
    origin: RequestOrigin,
  ): Promise<Record<string, string[]>> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      const staff = await tx.restaurantStaff.findFirst({
        where: { employeeId },
        select: { branchId: true },
      });
      if (!staff) throw notFound();
      const ids = [...new Set(dto.branch_ids)].filter((id) => id !== staff.branchId);
      const found = await tx.restaurantBranch.count({
        where: { id: { in: ids }, archivedAt: null },
      });
      if (found !== ids.length) throw fieldError({ branch_ids: ['not_found'] });
      await tx.staffBranchCover.deleteMany({ where: { employeeId } });
      if (ids.length)
        await tx.staffBranchCover.createMany({
          data: ids.map((branchId) => ({ employeeId, branchId, companyId: ctx.companyId })),
        });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ONLINE_SETTINGS_CHANGED',
        entityType: 'employee',
        entityId: employeeId,
        newValues: { covers: ids },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      const rows = await tx.staffBranchCover.findMany({
        select: { employeeId: true, branchId: true },
      });
      const out: Record<string, string[]> = {};
      for (const r of rows) (out[r.employeeId] ??= []).push(r.branchId);
      return out;
    });
  }

  // -------------------------------------------------------------------------
  // The owner's morning
  // -------------------------------------------------------------------------

  dashboard(ctx: AuthContext, query: DashboardQueryDto): Promise<DashboardPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      const company = await tx.company.findUniqueOrThrow({
        where: { id: ctx.companyId },
        select: { timezone: true },
      });
      const settings = await tx.supermarketSettings.findUnique({
        where: { companyId: ctx.companyId },
        select: { expiryWarningDays: true },
      });
      // Yesterday in the company's time zone, unless a day is named.
      const today = calendarDateIn(new Date(), company.timezone);
      const day = query.date
        ? (() => {
            const [y, m, d] = query.date.split('-').map(Number) as [number, number, number];
            return { year: y, month: m, day: d };
          })()
        : (() => {
            const t = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
            return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
          })();
      const from = instantAt(day, 0, company.timezone);
      const next = new Date(Date.UTC(day.year, day.month - 1, day.day + 1));
      const to = instantAt(
        { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() },
        0,
        company.timezone,
      );
      const date = `${String(day.year)}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;

      const branches = await tx.restaurantBranch.findMany({
        where: { archivedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, warehouseId: true },
      });
      const sales = await tx.storeSale.findMany({
        where: { createdAt: { gte: from, lt: to }, status: 'completed' },
        select: {
          branchId: true,
          kind: true,
          total: true,
          onlineOrder: { select: { id: true } },
          lines: { select: { lineTotal: true, unitCost: true, quantity: true } },
        },
      });
      const shifts = await tx.restaurantShift.findMany({
        where: { closedAt: { gte: from, lt: to }, countedCash: { not: null } },
        select: { branchId: true, expectedCash: true, countedCash: true },
      });
      const settlements = await tx.storeRiderSettlement.findMany({
        where: { createdAt: { gte: from, lt: to } },
        select: { branchId: true, expectedCash: true, countedCash: true },
      });
      const writeOffs = await tx.stockLotMove.findMany({
        where: { kind: 'written_off', createdAt: { gte: from, lt: to } },
        select: { quantity: true, lot: { select: { unitCost: true, warehouseId: true } } },
      });
      const warnUntil = new Date(
        Date.UTC(today.year, today.month - 1, today.day + (settings?.expiryWarningDays ?? 3)),
      );
      const lots = await tx.stockLot.findMany({
        where: { remaining: { gt: 0 }, expiryDate: { lte: warnUntil } },
        select: { warehouseId: true },
      });
      const stock = await tx.productStock.findMany({
        where: { product: { deletedAt: null, status: 'active', minStock: { gt: 0 } } },
        select: { warehouseId: true, quantity: true, product: { select: { minStock: true } } },
      });
      const lateDeliveries = await tx.purchaseOrder.count({
        where: {
          status: { in: ['approved', 'partially_received'] },
          expectedOn: { lt: new Date(Date.UTC(today.year, today.month - 1, today.day)) },
        },
      });
      const unsettled = await tx.storeOnlineOrder.groupBy({
        by: ['riderId'],
        where: { status: 'delivered' },
      });
      const waiting = await tx.storeOnlineOrder.count({
        where: { status: { in: ['placed', 'picking', 'ready'] } },
      });

      const zero = money('0');
      const dayOf = (
        branchId: string | null,
        warehouseId: string | null,
      ): Omit<BranchDay, 'branch'> => {
        const mine = sales.filter((s) => branchId === null || s.branchId === branchId);
        const sign = (s: (typeof sales)[number]): Decimal =>
          s.kind === 'return' ? money(s.total).negate() : money(s.total);
        const total = mine.reduce((sum, s) => sum.add(sign(s)), zero);
        const baskets = mine.filter((s) => s.kind === 'sale').length;
        let revenue = zero;
        let cost = zero;
        let costed = true;
        for (const s of mine) {
          for (const l of s.lines) {
            const value = money(l.lineTotal);
            revenue = s.kind === 'return' ? revenue.subtract(value) : revenue.add(value);
            if (l.unitCost === null) {
              costed = false;
              continue;
            }
            const c = money(l.unitCost)
              .rescale(6)
              .multiply(quantity(l.quantity), 'none')
              .rescale(2, 'nearest');
            cost = s.kind === 'return' ? cost.subtract(c) : cost.add(c);
          }
        }
        const online = mine.filter((s) => s.onlineOrder !== null && s.kind === 'sale');
        const myShifts = shifts.filter((s) => branchId === null || s.branchId === branchId);
        // Tills closed with a difference, and riders who handed in more or less than expected.
        const cashDifference = [
          ...myShifts.map((s) => ({ counted: s.countedCash, expected: s.expectedCash })),
          ...settlements
            .filter((s) => branchId === null || s.branchId === branchId)
            .map((s) => ({ counted: s.countedCash, expected: s.expectedCash })),
        ].reduce(
          (sum, s) => sum.add(money(s.counted ?? '0').subtract(money(s.expected ?? '0'))),
          zero,
        );
        const inWarehouse = (w: string): boolean => warehouseId === null || w === warehouseId;
        const waste = writeOffs
          .filter((w) => inWarehouse(w.lot.warehouseId))
          .reduce(
            (sum, w) =>
              sum.add(
                money(w.lot.unitCost)
                  .rescale(6)
                  .multiply(quantity(w.quantity).abs(), 'none')
                  .rescale(2, 'nearest'),
              ),
            zero,
          );
        return {
          sales: total.toString(),
          baskets,
          average: baskets
            ? total
                .divide(Decimal.parse(String(baskets), 0), 'nearest')
                .rescale(2, 'nearest')
                .toString()
            : '0.00',
          margin_percent:
            costed && revenue.isPositive()
              ? revenue
                  .subtract(cost)
                  .rescale(6)
                  .multiply(Decimal.parse('100', 0), 'none')
                  .divide(revenue, 'nearest')
                  .rescale(1, 'nearest')
                  .toString()
              : null,
          online_sales: online.reduce((sum, s) => sum.add(money(s.total)), zero).toString(),
          online_orders: online.length,
          cash_difference: cashDifference.toString(),
          waste: waste.toString(),
          near_expiry: lots.filter((l) => inWarehouse(l.warehouseId)).length,
          below_minimum: stock.filter(
            (s) =>
              inWarehouse(s.warehouseId) &&
              quantity(s.quantity).compare(quantity(s.product.minStock)) < 0,
          ).length,
        };
      };
      return {
        date,
        totals: dayOf(null, null),
        branches: branches.map((b) => ({
          branch: { id: b.id, name: b.name },
          ...dayOf(b.id, b.warehouseId ?? '-'),
        })),
        attention: {
          tills_with_difference: shifts.filter(
            (s) => !money(s.countedCash ?? '0').equals(money(s.expectedCash ?? '0')),
          ).length,
          lots_expiring: lots.length,
          below_minimum: stock.filter(
            (s) => quantity(s.quantity).compare(quantity(s.product.minStock)) < 0,
          ).length,
          late_deliveries: lateDeliveries,
          riders_unsettled: unsettled.length,
          orders_waiting: waiting,
        },
      };
    });
  }
}
