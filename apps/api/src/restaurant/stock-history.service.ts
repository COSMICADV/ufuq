/**
 * 1to1OS Business — restaurants and cafes: what a branch held on a past day,
 * and the owner's cost changes (Foodics guide topics 40 and 34).
 *
 *   - Stock on a day is each item's balance after its last movement before
 *     the end of that day (the company's time zone), read from the ledger.
 *   - A cost change sets what an item costs at a branch, with a reason. Where
 *     the branch holds the item it moves the average cost of that stock (what
 *     recipes and the cost report use); where it holds none it moves the
 *     product's own cost price, which is used until stock arrives. Each change
 *     is kept and audited; none is ever edited.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import {
  calendarDateIn,
  formatCalendarDate,
  instantAt,
  parseCalendarDate,
} from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { StockLedgerService } from '../warehouse/stock-ledger.service.js';
import { quantity } from '../warehouse/warehouse-rules.js';

import { nextDay, PRODUCT_SELECT, productRef, timeZone, userNames } from './cafe.service.js';
import type { ProductRef } from './cafe.service.js';
import { requireOwner, resolveAccess, resolveBranch } from './restaurant-access.js';
import { money } from './restaurant-rules.js';
import type { CostChangeDto } from './restaurant.dto.js';

export interface StockOnDayRow {
  readonly product: ProductRef;
  /** What the branch held at the end of the day asked for. */
  readonly quantity: string;
  /** What it holds now, and what one unit costs now. */
  readonly quantity_now: string;
  readonly unit_cost: string;
}

export interface StockOnDayPayload {
  readonly date: string;
  readonly today: string;
  readonly items: readonly StockOnDayRow[];
}

export interface CostChangePayload {
  readonly id: string;
  readonly product: ProductRef;
  readonly scope: 'stock' | 'product';
  readonly old_cost: string;
  readonly new_cost: string;
  readonly quantity: string;
  readonly reason: string;
  readonly by: string;
  readonly at: string;
}

@Injectable()
export class RestaurantStockHistoryService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
  ) {
    super(prisma, audit);
  }

  private async warehouseOf(
    tx: TenantClient,
    ctx: AuthContext,
    requested: string | undefined,
  ): Promise<string> {
    const access = await resolveAccess(tx, ctx);
    requireOwner(access);
    const branchId = await resolveBranch(tx, access, requested);
    const branch = await tx.restaurantBranch.findFirstOrThrow({
      where: { id: branchId },
      select: { warehouseId: true },
    });
    if (!branch.warehouseId) throw fieldError({ branch: ['warehouse_required'] });
    return branch.warehouseId;
  }

  stockOn(
    ctx: AuthContext,
    branchId: string | undefined,
    date: string | undefined,
  ): Promise<StockOnDayPayload> {
    return this.tenant(ctx, async (tx) => {
      const warehouseId = await this.warehouseOf(tx, ctx, branchId);
      const zone = await timeZone(tx, ctx.companyId);
      const today = calendarDateIn(new Date(), zone);
      const day = date ? parseCalendarDate(date) : today;
      if (!day) throw fieldError({ date: ['invalid'] });
      if (formatCalendarDate(day) > formatCalendarDate(today))
        throw fieldError({ date: ['future'] });
      const end = instantAt(nextDay(day), 0, zone);
      // Each item's balance after its last movement before the day ended.
      const then = await tx.$queryRaw<
        { product_id: string; balance_after: { toString(): string } }[]
      >`
        SELECT DISTINCT ON (product_id) product_id, balance_after
        FROM stock_movements
        WHERE warehouse_id = ${warehouseId}::uuid AND created_at < ${end}
        ORDER BY product_id, sequence DESC`;
      const now = await tx.productStock.findMany({
        where: { warehouseId },
        select: { productId: true, quantity: true, averageCost: true },
      });
      const ids = [...new Set([...then.map((r) => r.product_id), ...now.map((r) => r.productId)])];
      const products = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { ...PRODUCT_SELECT, costPrice: true },
        orderBy: { nameEn: 'asc' },
      });
      const thenBy = new Map(then.map((r) => [r.product_id, quantity(r.balance_after.toString())]));
      const nowBy = new Map(now.map((r) => [r.productId, r]));
      const items = products
        .map((p) => {
          const held = nowBy.get(p.id);
          const qtyNow = held ? quantity(held.quantity) : quantity('0');
          const cost = held && qtyNow.isPositive() ? money(held.averageCost) : money(p.costPrice);
          return {
            product: productRef(p),
            quantity: (thenBy.get(p.id) ?? quantity('0')).toString(),
            quantity_now: qtyNow.toString(),
            unit_cost: cost.toString(),
          };
        })
        // Items the branch never held, then or now, are left out.
        .filter((r) => thenBy.has(r.product.id) || quantity(r.quantity_now).isPositive());
      return { date: formatCalendarDate(day), today: formatCalendarDate(today), items };
    });
  }

  costChanges(ctx: AuthContext, branchId: string | undefined): Promise<CostChangePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const warehouseId = await this.warehouseOf(tx, ctx, branchId);
      const rows = await tx.stockCostChange.findMany({
        where: { warehouseId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return this.payloads(tx, rows);
    });
  }

  async changeCost(
    ctx: AuthContext,
    dto: CostChangeDto,
    origin: RequestOrigin,
  ): Promise<CostChangePayload> {
    return this.tenant(ctx, async (tx) => {
      const warehouseId = await this.warehouseOf(tx, ctx, dto.branch_id);
      const product = await tx.product.findFirst({
        where: { id: dto.product_id, deletedAt: null },
        select: { id: true, costPrice: true },
      });
      if (!product) throw notFound();
      const newCost = money(dto.new_cost);
      if (newCost.isNegative()) throw fieldError({ new_cost: ['invalid'] });
      const reason = dto.reason.trim();
      if (!reason) throw fieldError({ reason: ['required'] });
      const balances = await this.ledger.lock(tx, ctx.companyId, [
        { productId: product.id, warehouseId },
      ]);
      const balance = [...balances.values()][0];
      if (!balance) throw new Error('the locked balance is missing');
      const inStock = balance.quantity.isPositive();
      const oldCost = inStock ? balance.averageCost : money(product.costPrice);
      if (oldCost.compare(newCost) === 0) throw fieldError({ new_cost: ['unchanged'] });
      // Only the average cost moves; the quantity, and so the ledger, is untouched.
      if (inStock)
        await tx.productStock.update({
          where: { productId_warehouseId: { productId: product.id, warehouseId } },
          data: { averageCost: newCost.toString() },
        });
      else
        await tx.product.update({
          where: { id: product.id },
          data: { costPrice: newCost.toString() },
        });
      const row = await tx.stockCostChange.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          productId: product.id,
          warehouseId,
          scope: inStock ? 'stock' : 'product',
          oldCost: oldCost.toString(),
          newCost: newCost.toString(),
          quantity: balance.quantity.toString(),
          reason,
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STOCK_COST_CHANGED',
        entityType: 'stock_cost_change',
        entityId: row.id,
        oldValues: { cost: oldCost.toString() },
        newValues: {
          cost: newCost.toString(),
          product_id: product.id,
          warehouse_id: warehouseId,
          scope: row.scope,
          reason,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      const [payload] = await this.payloads(tx, [row]);
      if (!payload) throw new Error('the cost change vanished');
      return payload;
    });
  }

  private async payloads(
    tx: TenantClient,
    rows: readonly {
      id: string;
      productId: string;
      scope: string;
      oldCost: { toString(): string };
      newCost: { toString(): string };
      quantity: { toString(): string };
      reason: string;
      createdBy: string;
      createdAt: Date;
    }[],
  ): Promise<CostChangePayload[]> {
    const products = await tx.product.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.productId))] } },
      select: PRODUCT_SELECT,
    });
    const byId = new Map(products.map((p) => [p.id, productRef(p)]));
    const names = await userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    return rows.flatMap((r) => {
      const product = byId.get(r.productId);
      if (!product) return [];
      return [
        {
          id: r.id,
          product,
          scope: r.scope === 'product' ? ('product' as const) : ('stock' as const),
          old_cost: money(r.oldCost.toString()).toString(),
          new_cost: money(r.newCost.toString()).toString(),
          quantity: quantity(r.quantity.toString()).toString(),
          reason: r.reason,
          by: names.get(r.createdBy) ?? '',
          at: r.createdAt.toISOString(),
        },
      ];
    });
  }
}
