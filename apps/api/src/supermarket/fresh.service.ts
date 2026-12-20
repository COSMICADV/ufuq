/**
 * 1to1OS Business — Supermarket, phase 2b: fresh food.
 *
 * - Settings: the scale-label prefix and how many days before expiry a lot
 *   shows as "expiring soon" (the owner).
 * - Lots near expiry: mark a lot down (a lower price at its branch until
 *   the end of its expiry date, or until it sells out) or write it off
 *   (out of stock through the ledger, and out of the lot).
 * - Store prices: a branch's own price or a price for all branches, now or
 *   from a later moment (a scheduled change), until an optional end.
 * - Shelf labels: each product's price at a branch on a day, with the ones
 *   whose price changes that day first.
 *
 * Branch roles see their own branch's warehouse; the owner and a buyer see
 * every one (`scopeOf`).
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { Prisma, PrismaClient, TenantClient } from '@ufuq/db';

import {
  calendarDateIn,
  formatCalendarDate,
  instantAt,
  parseCalendarDate,
} from '../attendance/zoned-time.js';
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

import { inScope, scopeOf } from './buying.service.js';
import { addDays, daysBetween, effectivePrice, expiryState, markedDown } from './fresh-rules.js';
import type { ExpiryState, PriceSource, StorePriceRow } from './fresh-rules.js';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- runtime DTO classes.
import {
  CreatePriceDto,
  LabelsPrintedDto,
  LabelsQueryDto,
  LotsQueryDto,
  MarkdownDto,
  PricesQueryDto,
  UpdateSettingsDto,
  WriteOffDto,
} from './fresh.dto.js';
import { allows, requireAction, requireOwner, resolveSupermarket } from './supermarket-access.js';
import type { SupermarketAccess } from './supermarket-access.js';
import { money, quantity, quantityProblem } from './supermarket-rules.js';
import { takeFromLot } from './stock-lots.js';
import { loadStorePrices } from './store-prices.js';

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface FreshSettings {
  readonly scale_prefix: string;
  readonly expiry_warning_days: number;
}

export interface FreshOptions {
  readonly settings: FreshSettings;
  readonly today: string;
  readonly branches: readonly { id: string; name: string; warehouse_id: string | null }[];
  readonly warehouses: readonly { id: string; name_ar: string; name_en: string }[];
  readonly products: readonly {
    id: string;
    name_ar: string;
    name_en: string;
    sku: string;
    unit: string;
    price: string;
    sold_by_weight: boolean;
  }[];
}

export interface LotPayload {
  readonly id: string;
  readonly product: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
    readonly unit: string;
    readonly sold_by_weight: boolean;
  };
  readonly warehouse: { readonly id: string; readonly name_ar: string; readonly name_en: string };
  readonly lot_code: string | null;
  readonly expiry_date: string;
  readonly days_left: number;
  readonly state: ExpiryState;
  readonly received: string;
  readonly remaining: string;
  readonly unit_cost: string;
  /** What it sells at now, at the lot's branch (null without a branch). */
  readonly price: string | null;
  readonly markdown: {
    readonly id: string;
    readonly price: string;
    readonly ends_at: string;
  } | null;
}

export type PriceStatus = 'scheduled' | 'active' | 'ended' | 'cancelled';

export interface StorePricePayload {
  readonly id: string;
  readonly kind: 'price' | 'markdown';
  readonly product: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
  };
  readonly branch: { readonly id: string; readonly name: string } | null;
  readonly price: string;
  readonly base_price: string;
  readonly starts_at: string;
  readonly ends_at: string | null;
  readonly status: PriceStatus;
  readonly note: string | null;
  readonly created_by: string;
  readonly created_at: string;
}

export interface LabelProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  readonly sold_by_weight: boolean;
  readonly barcode: string | null;
  readonly price: string;
  readonly base_price: string;
  readonly source: PriceSource;
  /** Its price at this branch changes on this day. */
  readonly changed: boolean;
}

export interface LabelsPayload {
  readonly date: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly products: readonly LabelProduct[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function personName(user: {
  email: string;
  employee: { firstName: string; lastName: string } | null;
}): string {
  return user.employee ? `${user.employee.firstName} ${user.employee.lastName}`.trim() : user.email;
}

function badState(): AppException {
  return new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
}

function dayOf(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function statusOf(
  row: { startsAt: Date; endsAt: Date | null; cancelledAt: Date | null },
  now: Date,
): PriceStatus {
  if (row.cancelledAt) return 'cancelled';
  if (row.startsAt > now) return 'scheduled';
  if (row.endsAt && row.endsAt <= now) return 'ended';
  return 'active';
}

function requireAny(access: SupermarketAccess, ...actions: ('fresh' | 'prices')[]): void {
  if (!access.enabled) throw notFound();
  if (!actions.some((a) => allows(access, a))) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}

@Injectable()
export class FreshService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Settings and options
  // -------------------------------------------------------------------------

  private async settingsOf(tx: TenantClient, companyId: string): Promise<FreshSettings> {
    const row = await tx.supermarketSettings.findUnique({
      where: { companyId },
      select: { scalePrefix: true, expiryWarningDays: true },
    });
    return {
      scale_prefix: row?.scalePrefix ?? '21',
      expiry_warning_days: row?.expiryWarningDays ?? 3,
    };
  }

  private async zoneOf(tx: TenantClient, companyId: string): Promise<string> {
    const company = await tx.company.findUnique({
      where: { id: companyId },
      select: { timezone: true },
    });
    return company?.timezone ?? 'Africa/Cairo';
  }

  updateSettings(
    ctx: AuthContext,
    dto: UpdateSettingsDto,
    origin: RequestOrigin,
  ): Promise<FreshSettings> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      const before = await this.settingsOf(tx, ctx.companyId);
      const data = {
        ...(dto.scale_prefix !== undefined ? { scalePrefix: dto.scale_prefix } : {}),
        ...(dto.expiry_warning_days !== undefined
          ? { expiryWarningDays: dto.expiry_warning_days }
          : {}),
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      };
      await tx.supermarketSettings.upsert({
        where: { companyId: ctx.companyId },
        create: { companyId: ctx.companyId, ...data },
        update: data,
      });
      const after = await this.settingsOf(tx, ctx.companyId);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'SUPERMARKET_SETTINGS_CHANGED',
        entityType: 'supermarket_settings',
        entityId: ctx.companyId,
        oldValues: { ...before },
        newValues: { ...after },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return after;
    });
  }

  options(ctx: AuthContext): Promise<FreshOptions> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'fresh', 'prices');
      const scope = await scopeOf(tx, access);
      const zone = await this.zoneOf(tx, ctx.companyId);
      const [branches, warehouses, products] = await Promise.all([
        tx.restaurantBranch.findMany({
          where: { archivedAt: null },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, warehouseId: true },
        }),
        tx.warehouse.findMany({
          where: { deletedAt: null },
          orderBy: { nameEn: 'asc' },
          select: { id: true, nameAr: true, nameEn: true },
        }),
        tx.product.findMany({
          where: { deletedAt: null, status: 'active' },
          orderBy: { nameEn: 'asc' },
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            sku: true,
            unit: true,
            sellingPrice: true,
            soldByWeight: true,
          },
        }),
      ]);
      return {
        settings: await this.settingsOf(tx, ctx.companyId),
        today: formatCalendarDate(calendarDateIn(new Date(), zone)),
        branches: branches
          .filter((b) => scope === null || b.warehouseId === scope)
          .map((b) => ({ id: b.id, name: b.name, warehouse_id: b.warehouseId })),
        warehouses: warehouses
          .filter((w) => inScope(scope, w.id))
          .map((w) => ({ id: w.id, name_ar: w.nameAr, name_en: w.nameEn })),
        products: products.map((p) => ({
          id: p.id,
          name_ar: p.nameAr,
          name_en: p.nameEn,
          sku: p.sku,
          unit: p.unit,
          price: money(p.sellingPrice).toString(),
          sold_by_weight: p.soldByWeight,
        })),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Lots near expiry
  // -------------------------------------------------------------------------

  lots(ctx: AuthContext, query: LotsQueryDto): Promise<LotPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'fresh');
      const scope = await scopeOf(tx, access);
      if (scope === 'none') return [];
      if (query.warehouse_id && !inScope(scope, query.warehouse_id)) throw notFound();
      const settings = await this.settingsOf(tx, ctx.companyId);
      const zone = await this.zoneOf(tx, ctx.companyId);
      const today = formatCalendarDate(calendarDateIn(new Date(), zone));
      const until = addDays(today, settings.expiry_warning_days);
      const warehouseId = query.warehouse_id ?? scope ?? undefined;
      const rows = await tx.stockLot.findMany({
        where: {
          remaining: { gt: 0 },
          ...(warehouseId ? { warehouseId } : {}),
          ...(query.show === 'all' ? {} : { expiryDate: { lte: new Date(`${until}T00:00:00Z`) } }),
        },
        orderBy: [{ expiryDate: 'asc' }, { createdAt: 'asc' }],
        take: 500,
        include: LOT_INCLUDE,
      });
      return this.lotPayloads(tx, rows, today, settings.expiry_warning_days);
    });
  }

  private async lotPayloads(
    tx: TenantClient,
    rows: readonly LotRow[],
    today: string,
    warningDays: number,
  ): Promise<LotPayload[]> {
    // Each warehouse's branch, for the price the lot sells at.
    const branches = await tx.restaurantBranch.findMany({
      where: {
        archivedAt: null,
        warehouseId: { in: [...new Set(rows.map((r) => r.warehouseId))] },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, warehouseId: true },
    });
    const branchOf = new Map<string, string>();
    for (const b of branches)
      if (b.warehouseId && !branchOf.has(b.warehouseId)) branchOf.set(b.warehouseId, b.id);
    const now = new Date();
    const productIds = [...new Set(rows.map((r) => r.productId))];
    const priceRows = productIds.length > 0 ? await loadStorePrices(tx, null, productIds, now) : [];
    return rows.map((r) => {
      const expiry = dayOf(r.expiryDate);
      const branchId = branchOf.get(r.warehouseId) ?? null;
      const price = branchId
        ? effectivePrice(
            money(r.product.sellingPrice),
            priceRows.filter((p) => p.productId === r.productId),
            branchId,
            now,
          ).price.toString()
        : null;
      const markdown = r.markdowns.find((m) => m.endsAt !== null && m.endsAt > now);
      return {
        id: r.id,
        product: {
          id: r.product.id,
          name_ar: r.product.nameAr,
          name_en: r.product.nameEn,
          sku: r.product.sku,
          unit: r.product.unit,
          sold_by_weight: r.product.soldByWeight,
        },
        warehouse: { id: r.warehouse.id, name_ar: r.warehouse.nameAr, name_en: r.warehouse.nameEn },
        lot_code: r.lotCode,
        expiry_date: expiry,
        days_left: daysBetween(today, expiry),
        state: expiryState(expiry, today, warningDays),
        received: quantity(r.received).toString(),
        remaining: quantity(r.remaining).toString(),
        unit_cost: money(r.unitCost).toString(),
        price,
        markdown:
          markdown && markdown.endsAt
            ? {
                id: markdown.id,
                price: money(markdown.price).toString(),
                ends_at: markdown.endsAt.toISOString(),
              }
            : null,
      };
    });
  }

  private async lotInScope(tx: TenantClient, access: SupermarketAccess, id: string) {
    const lot = await tx.stockLot.findFirst({
      where: { id },
      select: {
        id: true,
        productId: true,
        warehouseId: true,
        expiryDate: true,
        remaining: true,
        unitCost: true,
        lotCode: true,
        product: { select: { soldByWeight: true, sellingPrice: true } },
      },
    });
    if (!lot || !inScope(await scopeOf(tx, access), lot.warehouseId)) throw notFound();
    return lot;
  }

  /**
   * A lower price for a lot near its expiry, at every branch its warehouse
   * serves, until the end of its expiry date (or until it sells out). It
   * replaces the lot's earlier markdown, and is a percentage off the price
   * the product sells at there without markdowns.
   */
  markdown(
    ctx: AuthContext,
    id: string,
    dto: MarkdownDto,
    origin: RequestOrigin,
  ): Promise<LotPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'fresh');
      await tx.$queryRaw`SELECT id FROM stock_lots WHERE id = ${id}::uuid FOR UPDATE`;
      const lot = await this.lotInScope(tx, access, id);
      if (!quantity(lot.remaining).isPositive()) throw badState();
      const zone = await this.zoneOf(tx, ctx.companyId);
      const today = formatCalendarDate(calendarDateIn(new Date(), zone));
      const expiry = dayOf(lot.expiryDate);
      if (expiry < today) throw fieldError({ lot: ['expired'] });
      const branches = await tx.restaurantBranch.findMany({
        where: { archivedAt: null, warehouseId: lot.warehouseId },
        select: { id: true },
      });
      if (branches.length === 0) throw fieldError({ branch: ['warehouse_required'] });

      const now = new Date();
      await tx.storePrice.updateMany({
        where: { lotId: id, cancelledAt: null },
        data: { cancelledAt: now, cancelledBy: ctx.userId },
      });
      const expiryDay = parseCalendarDate(addDays(expiry, 1));
      if (!expiryDay) throw fieldError({ lot: ['invalid'] });
      const endsAt = instantAt(expiryDay, 0, zone);
      const rows = (await loadStorePrices(tx, null, [lot.productId], now)).filter(
        (r) => r.kind === 'price',
      );
      const prices: Record<string, string> = {};
      for (const b of branches) {
        const before = effectivePrice(money(lot.product.sellingPrice), rows, b.id, now).price;
        const price = markedDown(before, dto.percent);
        prices[b.id] = price.toString();
        await tx.storePrice.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            productId: lot.productId,
            branchId: b.id,
            kind: 'markdown',
            price: price.toString(),
            startsAt: now,
            endsAt,
            lotId: id,
            note: `-${String(dto.percent)}%`,
            createdBy: ctx.userId,
          },
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STOCK_LOT_MARKED_DOWN',
        entityType: 'stock_lot',
        entityId: id,
        newValues: { percent: dto.percent, prices, ends_at: endsAt.toISOString() },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.oneLot(tx, ctx, id);
    });
  }

  /** Take a quantity of a lot out of stock: expired, damaged or another reason. */
  writeOff(
    ctx: AuthContext,
    id: string,
    dto: WriteOffDto,
    origin: RequestOrigin,
  ): Promise<LotPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'fresh');
      const lot = await this.lotInScope(tx, access, id);
      const amount = quantity(dto.quantity);
      const problem = quantityProblem(amount, lot.product.soldByWeight);
      if (problem) throw fieldError({ quantity: [problem] });
      if (amount.compare(quantity(lot.remaining)) > 0)
        throw fieldError({ quantity: ['too_large'] });

      // The ledger's locks first (product, then balance), then the lot's.
      const products = await this.ledger.lockProducts(tx, [lot.productId]);
      const locked = await this.ledger.lock(tx, ctx.companyId, [
        { productId: lot.productId, warehouseId: lot.warehouseId },
      ]);
      const balance = locked.get(`${lot.productId}|${lot.warehouseId}`);
      const cost =
        balance && balance.quantity.isPositive()
          ? balance.averageCost
          : (products.get(lot.productId)?.costPrice ?? money(lot.unitCost));
      const reason = dto.note ? `${dto.reason}: ${dto.note}` : dto.reason;
      await this.ledger.post(
        tx,
        ctx.companyId,
        ctx.userId,
        locked,
        [
          {
            productId: lot.productId,
            warehouseId: lot.warehouseId,
            type: 'damage',
            quantity: amount.negate(),
            unitCost: cost,
            reason,
            referenceType: 'stock_lot',
            referenceId: id,
          },
        ],
        new Date(),
      );
      const taken = await takeFromLot(tx, ctx.companyId, ctx.userId, id, amount, reason);
      if (!taken?.taken) throw fieldError({ quantity: ['too_large'] });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STOCK_LOT_WRITTEN_OFF',
        entityType: 'stock_lot',
        entityId: id,
        newValues: {
          quantity: amount.toString(),
          reason: dto.reason,
          ...(dto.note ? { note: dto.note } : {}),
          remaining: taken.remaining.toString(),
          value: cost.rescale(6).multiply(amount, 'none').rescale(2, 'nearest').toString(),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.oneLot(tx, ctx, id);
    });
  }

  private async oneLot(tx: TenantClient, ctx: AuthContext, id: string): Promise<LotPayload> {
    const settings = await this.settingsOf(tx, ctx.companyId);
    const zone = await this.zoneOf(tx, ctx.companyId);
    const today = formatCalendarDate(calendarDateIn(new Date(), zone));
    const rows = await tx.stockLot.findMany({ where: { id }, include: LOT_INCLUDE });
    const [lot] = await this.lotPayloads(tx, rows, today, settings.expiry_warning_days);
    if (!lot) throw notFound();
    return lot;
  }

  // -------------------------------------------------------------------------
  // Store prices
  // -------------------------------------------------------------------------

  prices(ctx: AuthContext, query: PricesQueryDto): Promise<StorePricePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'prices', 'fresh');
      const now = new Date();
      const history = query.history === 'true';
      const rows = await tx.storePrice.findMany({
        where: {
          ...(query.product_id ? { productId: query.product_id } : {}),
          ...(query.branch_id ? { OR: [{ branchId: query.branch_id }, { branchId: null }] } : {}),
          ...(history
            ? {}
            : { cancelledAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }),
        },
        orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
        take: 500,
        include: {
          product: {
            select: { id: true, nameAr: true, nameEn: true, sku: true, sellingPrice: true },
          },
          branch: { select: { id: true, name: true } },
        },
      });
      const users = await tx.user.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } },
        select: {
          id: true,
          email: true,
          employee: { select: { firstName: true, lastName: true } },
        },
      });
      const names = new Map(users.map((u) => [u.id, personName(u)]));
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind === 'markdown' ? 'markdown' : 'price',
        product: {
          id: r.product.id,
          name_ar: r.product.nameAr,
          name_en: r.product.nameEn,
          sku: r.product.sku,
        },
        branch: r.branch ? { id: r.branch.id, name: r.branch.name } : null,
        price: money(r.price).toString(),
        base_price: money(r.product.sellingPrice).toString(),
        starts_at: r.startsAt.toISOString(),
        ends_at: r.endsAt ? r.endsAt.toISOString() : null,
        status: statusOf(r, now),
        note: r.note,
        created_by: names.get(r.createdBy) ?? '',
        created_at: r.createdAt.toISOString(),
      }));
    });
  }

  createPrice(
    ctx: AuthContext,
    dto: CreatePriceDto,
    origin: RequestOrigin,
  ): Promise<StorePricePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'prices');
      const product = await tx.product.findFirst({
        where: { id: dto.product_id, deletedAt: null },
        select: { id: true },
      });
      if (!product) throw fieldError({ product_id: ['not_found'] });
      const branchId = dto.branch_id ?? null;
      if (branchId) {
        const branch = await tx.restaurantBranch.findFirst({
          where: { id: branchId, archivedAt: null },
          select: { id: true },
        });
        if (!branch) throw fieldError({ branch_id: ['not_found'] });
      }
      const now = new Date();
      // A price starts now or later: the past is not re-priced.
      const startsAt = dto.starts_at ? new Date(dto.starts_at) : now;
      if (startsAt.getTime() < now.getTime() - 60_000) throw fieldError({ starts_at: ['invalid'] });
      const endsAt = dto.ends_at ? new Date(dto.ends_at) : null;
      if (endsAt && endsAt <= startsAt) throw fieldError({ ends_at: ['end_before_start'] });
      const id = generateId();
      await tx.storePrice.create({
        data: {
          id,
          companyId: ctx.companyId,
          productId: product.id,
          branchId,
          kind: 'price',
          price: money(dto.price).toString(),
          startsAt: startsAt < now ? now : startsAt,
          endsAt,
          note: dto.note?.trim() || null,
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_PRICE_SCHEDULED',
        entityType: 'store_price',
        entityId: id,
        newValues: {
          product_id: product.id,
          branch_id: branchId,
          price: money(dto.price).toString(),
          starts_at: startsAt.toISOString(),
          ends_at: endsAt ? endsAt.toISOString() : null,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.onePrice(tx, id);
    });
  }

  /** Cancel a price: a scheduled one never starts, an active one stops now. */
  cancelPrice(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<StorePricePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      await tx.$queryRaw`SELECT id FROM store_prices WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.storePrice.findFirst({
        where: { id },
        select: {
          id: true,
          kind: true,
          startsAt: true,
          endsAt: true,
          cancelledAt: true,
          lot: { select: { warehouseId: true } },
        },
      });
      if (!row) throw notFound();
      // A markdown belongs to its branch's fresh-food staff; any other price to pricing.
      if (row.kind === 'markdown') {
        requireAction(access, 'fresh');
        if (!row.lot || !inScope(await scopeOf(tx, access), row.lot.warehouseId)) throw notFound();
      } else {
        requireAction(access, 'prices');
      }
      const now = new Date();
      const status = statusOf(row, now);
      if (status === 'cancelled' || status === 'ended') throw badState();
      await tx.storePrice.update({
        where: { id },
        data: { cancelledAt: now, cancelledBy: ctx.userId },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_PRICE_CANCELLED',
        entityType: 'store_price',
        entityId: id,
        oldValues: { status },
        newValues: { status: 'cancelled' },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.onePrice(tx, id);
    });
  }

  private async onePrice(tx: TenantClient, id: string): Promise<StorePricePayload> {
    const row = await tx.storePrice.findFirst({
      where: { id },
      include: {
        product: {
          select: { id: true, nameAr: true, nameEn: true, sku: true, sellingPrice: true },
        },
        branch: { select: { id: true, name: true } },
      },
    });
    if (!row) throw notFound();
    const user = await tx.user.findFirst({
      where: { id: row.createdBy },
      select: { email: true, employee: { select: { firstName: true, lastName: true } } },
    });
    return {
      id: row.id,
      kind: row.kind === 'markdown' ? 'markdown' : 'price',
      product: {
        id: row.product.id,
        name_ar: row.product.nameAr,
        name_en: row.product.nameEn,
        sku: row.product.sku,
      },
      branch: row.branch ? { id: row.branch.id, name: row.branch.name } : null,
      price: money(row.price).toString(),
      base_price: money(row.product.sellingPrice).toString(),
      starts_at: row.startsAt.toISOString(),
      ends_at: row.endsAt ? row.endsAt.toISOString() : null,
      status: statusOf(row, new Date()),
      note: row.note,
      created_by: user ? personName(user) : '',
      created_at: row.createdAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Shelf labels
  // -------------------------------------------------------------------------

  private async labelBranch(
    tx: TenantClient,
    access: SupermarketAccess,
    requested: string | undefined,
  ): Promise<{ id: string; name: string }> {
    const everyBranch = access.owner || access.role === 'buyer';
    const id = everyBranch ? requested : (access.branchId ?? undefined);
    if (!everyBranch && requested && requested !== access.branchId) throw notFound();
    const branch = id
      ? await tx.restaurantBranch.findFirst({
          where: { id, archivedAt: null },
          select: { id: true, name: true },
        })
      : await tx.restaurantBranch.findFirst({
          where: { archivedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true, name: true },
        });
    if (!branch) throw id ? notFound() : fieldError({ branch_id: ['required'] });
    return branch;
  }

  /**
   * Every product's price at a branch on a day, the products whose price
   * changes that day first: a changed product at its price after the day's
   * last change, the rest at their price during the day.
   */
  labels(ctx: AuthContext, query: LabelsQueryDto): Promise<LabelsPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'fresh', 'prices');
      const branch = await this.labelBranch(tx, access, query.branch_id);
      const zone = await this.zoneOf(tx, ctx.companyId);
      const date = query.date ?? formatCalendarDate(calendarDateIn(new Date(), zone));
      const day = parseCalendarDate(date);
      if (!day) throw fieldError({ date: ['invalid'] });
      const from = instantAt(day, 0, zone);
      const to = instantAt(day, 24 * 60, zone);

      const products = await tx.product.findMany({
        where: { deletedAt: null, status: 'active' },
        orderBy: { nameEn: 'asc' },
        select: {
          id: true,
          nameAr: true,
          nameEn: true,
          sku: true,
          unit: true,
          soldByWeight: true,
          sellingPrice: true,
          barcodes: { select: { code: true }, orderBy: { createdAt: 'asc' }, take: 1 },
        },
      });
      const rows = await loadStorePrices(tx, branch.id, null, from);
      const lastChange = new Map<string, Date>();
      const within = (d: Date | null): d is Date => d !== null && d >= from && d < to;
      for (const r of rows) {
        for (const moment of [r.startsAt, r.endsAt]) {
          if (!within(moment)) continue;
          const seen = lastChange.get(r.productId);
          if (!seen || moment > seen) lastChange.set(r.productId, moment);
        }
      }
      const now = new Date();
      const during = now < from ? from : now >= to ? new Date(to.getTime() - 1) : now;
      const byProduct = new Map<string, StorePriceRow[]>();
      for (const r of rows) byProduct.set(r.productId, [...(byProduct.get(r.productId) ?? []), r]);
      const out: LabelProduct[] = products.map((p) => {
        const changedAt = lastChange.get(p.id);
        const price = effectivePrice(
          money(p.sellingPrice),
          byProduct.get(p.id) ?? [],
          branch.id,
          changedAt ?? during,
        );
        return {
          id: p.id,
          name_ar: p.nameAr,
          name_en: p.nameEn,
          sku: p.sku,
          unit: p.unit,
          sold_by_weight: p.soldByWeight,
          barcode: p.barcodes[0]?.code ?? null,
          price: price.price.toString(),
          base_price: money(p.sellingPrice).toString(),
          source: price.source,
          changed: changedAt !== undefined,
        };
      });
      out.sort((a, b) => Number(b.changed) - Number(a.changed));
      return { date, branch, products: out };
    });
  }

  /** Shelf labels were printed: recorded for the audit trail only. */
  labelsPrinted(
    ctx: AuthContext,
    dto: LabelsPrintedDto,
    origin: RequestOrigin,
  ): Promise<{ printed: number }> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAny(access, 'fresh', 'prices');
      const branch = await this.labelBranch(tx, access, dto.branch_id);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'SHELF_LABELS_PRINTED',
        entityType: 'restaurant_branch',
        entityId: branch.id,
        newValues: { products: dto.product_ids.length },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return { printed: dto.product_ids.length };
    });
  }
}

const LOT_INCLUDE = {
  product: {
    select: {
      id: true,
      nameAr: true,
      nameEn: true,
      sku: true,
      unit: true,
      soldByWeight: true,
      sellingPrice: true,
    },
  },
  warehouse: { select: { id: true, nameAr: true, nameEn: true } },
  markdowns: {
    where: { cancelledAt: null },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, price: true, endsAt: true },
  },
} as const satisfies Prisma.StockLotInclude;

type LotRow = Prisma.StockLotGetPayload<{ include: typeof LOT_INCLUDE }>;
