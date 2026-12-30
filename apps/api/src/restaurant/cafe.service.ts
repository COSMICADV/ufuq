/**
 * 1to1OS Business — the cafe, phases 1 and 2: its settings, stations, choice
 * groups and the stock work behind the bar (waste, batch prep, counts), and
 * the cost of what was sold.
 *
 *   - The cafe is a setting of Restaurants & Cafés: orders are taken and
 *     paid at the counter (orders.service.ts), menu prices may include VAT,
 *     and tips may be taken.
 *   - Choice groups belong to the company and are offered by items. A choice
 *     that is removed is archived, never deleted, so old orders keep it.
 *   - Waste, batches and counts move stock through the ledger at the branch's
 *     warehouse, each with its own record and an audit entry; each is
 *     idempotent by the client's key.
 */

import { Inject, Injectable } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { calendarDateIn, instantAt, parseCalendarDate } from '../attendance/zoned-time.js';
import type { CalendarDate } from '../attendance/zoned-time.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { StockLedgerService } from '../warehouse/stock-ledger.service.js';
import type { LedgerEntry, LockedBalance } from '../warehouse/stock-ledger.service.js';
import { parseQuantity, quantity } from '../warehouse/warehouse-rules.js';

import { batchUse, countGap, groupRuleProblem, taxInside, unitCostOf } from './cafe-rules.js';
import type { WasteReason } from './cafe-rules.js';
import { productCosts } from './recipe-costs.js';
import {
  can,
  requireAction,
  requireOwner,
  resolveAccess,
  resolveBranch,
} from './restaurant-access.js';
import type { RestaurantAccess } from './restaurant-access.js';
import type {
  BatchDto,
  CafeSettingsDto,
  ChoiceGroupDto,
  ChoiceRecipeDto,
  CostQueryDto,
  PrepRecipeDto,
  StationDto,
  StockCountDto,
  UpdateChoiceGroupDto,
  UpdatePrepRecipeDto,
  UpdateStationDto,
  WasteDto,
} from './restaurant.dto.js';
import { money } from './restaurant-rules.js';

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface CafeSettingsPayload {
  readonly counter_first: boolean;
  readonly prices_include_tax: boolean;
  readonly tips: boolean;
  /** Percent of the subtotal a cashier may take off alone; null: no limit. */
  readonly discount_limit: string | null;
}

export interface StationPayload {
  readonly id: string;
  readonly name: string;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly category_count: number;
}

export interface ChoiceGroupPayload {
  readonly id: string;
  readonly name: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly item_count: number;
  readonly choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly available: boolean;
    /** A combo's part: the dish (and size) of the menu it stands for. */
    readonly menu_item_id: string | null;
    readonly size_id: string | null;
    /** Owner only: how many stock lines the choice changes. */
    readonly recipe_lines?: number;
  }[];
}

export interface ProductRef {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
}

export interface ChoiceRecipePayload {
  readonly choice_id: string;
  readonly lines: readonly {
    readonly id: string;
    readonly product: ProductRef;
    readonly quantity: string;
    readonly replaces: ProductRef | null;
    readonly unit_cost: string;
    /** What the line adds to a unit's cost (the replaced product's saving is not taken off). */
    readonly cost: string;
  }[];
}

export interface StockProductPayload extends ProductRef {
  readonly quantity: string;
  /** Owner only. */
  readonly unit_cost?: string;
}

export interface WastePayload {
  readonly id: string;
  readonly product: ProductRef;
  readonly quantity: string;
  readonly reason: WasteReason;
  readonly note: string | null;
  /** Owner only. */
  readonly cost?: string;
  readonly by: string;
  readonly at: string;
}

export interface PrepRecipePayload {
  readonly id: string;
  readonly product: ProductRef;
  readonly yield: string;
  readonly note: string | null;
  readonly archived: boolean;
  readonly lines: readonly { readonly product: ProductRef; readonly quantity: string }[];
  /** Owner only: what one batch costs at today's costs. */
  readonly batch_cost?: string;
}

export interface BatchPayload {
  readonly id: string;
  readonly recipe_id: string;
  readonly product: ProductRef;
  readonly batches: string;
  readonly made: string;
  /** Owner only. */
  readonly cost?: string;
  readonly by: string;
  readonly at: string;
}

export interface CountPayload {
  readonly id: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly note: string | null;
  readonly by: string;
  readonly at: string;
  readonly lines: readonly {
    readonly product: ProductRef;
    readonly expected: string;
    readonly counted: string;
    /** Counted − expected: negative is missing. */
    readonly gap: string;
    readonly value: string;
  }[];
  /** The value of every gap together (negative: stock lost). */
  readonly gap_value: string;
}

export interface CostReportPayload {
  readonly from: string;
  readonly to: string;
  readonly items: readonly {
    readonly name: string;
    readonly size_name: string | null;
    readonly units: number;
    /** Sales before VAT. */
    readonly sales: string;
    /** Ingredient cost of the units that had a recipe. */
    readonly cost: string;
    readonly cost_per_unit: string | null;
    readonly margin_percent: string | null;
    /** Units sold without a recipe (their cost is unknown). */
    readonly unknown_units: number;
  }[];
  readonly totals: {
    readonly sales: string;
    readonly cost: string;
    readonly margin_percent: string | null;
    readonly waste: string;
    readonly count_gap: string;
  };
}

export const PRODUCT_SELECT = {
  id: true,
  nameAr: true,
  nameEn: true,
  sku: true,
  unit: true,
} as const satisfies Prisma.ProductSelect;

export function productRef(row: {
  id: string;
  nameAr: string;
  nameEn: string;
  sku: string;
  unit: string;
}): ProductRef {
  return { id: row.id, name_ar: row.nameAr, name_en: row.nameEn, sku: row.sku, unit: row.unit };
}

const GROUP_INCLUDE = {
  choices: {
    where: { archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { _count: { select: { recipeLines: true } } },
  },
  _count: { select: { items: true } },
} as const satisfies Prisma.MenuOptionGroupInclude;
type GroupRow = Prisma.MenuOptionGroupGetPayload<{ include: typeof GROUP_INCLUDE }>;

function groupPayload(row: GroupRow, owner: boolean): ChoiceGroupPayload {
  return {
    id: row.id,
    name: row.name,
    min_choices: row.minChoices,
    max_choices: row.maxChoices,
    sort_order: row.sortOrder,
    archived: row.archivedAt !== null,
    item_count: row._count.items,
    choices: row.choices.map((c) => ({
      id: c.id,
      name: c.name,
      price: money(c.price).toString(),
      available: c.available,
      menu_item_id: c.menuItemId,
      size_id: c.sizeId,
      ...(owner ? { recipe_lines: c._count.recipeLines } : {}),
    })),
  };
}

function isUnique(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** The day after a calendar date (no time zone involved). */
export function nextDay(date: CalendarDate): CalendarDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

@Injectable()
export class CafeService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  settings(ctx: AuthContext): Promise<CafeSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.enabled) throw notFound();
      return cafeSettings(tx, ctx.companyId);
    });
  }

  saveSettings(
    ctx: AuthContext,
    dto: CafeSettingsDto,
    origin: RequestOrigin,
  ): Promise<CafeSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const before = await cafeSettings(tx, ctx.companyId);
      const data = {
        ...(dto.counter_first !== undefined ? { counterFirst: dto.counter_first } : {}),
        ...(dto.prices_include_tax !== undefined
          ? { pricesIncludeTax: dto.prices_include_tax }
          : {}),
        ...(dto.tips !== undefined ? { tips: dto.tips } : {}),
        ...(dto.discount_limit !== undefined ? { discountLimit: dto.discount_limit } : {}),
      };
      await tx.restaurantSettings.upsert({
        where: { companyId: ctx.companyId },
        create: { companyId: ctx.companyId, ...data },
        update: data,
      });
      const after = await cafeSettings(tx, ctx.companyId);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'CAFE_SETTINGS_CHANGED',
        entityType: 'restaurant_settings',
        entityId: ctx.companyId,
        oldValues: { ...before },
        newValues: { ...after },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return after;
    });
  }

  // -------------------------------------------------------------------------
  // Stations
  // -------------------------------------------------------------------------

  stations(ctx: AuthContext): Promise<StationPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.enabled) throw notFound();
      const rows = await tx.prepStation.findMany({
        where: access.owner ? {} : { archivedAt: null },
        orderBy: [
          { archivedAt: { sort: 'asc', nulls: 'first' } },
          { sortOrder: 'asc' },
          { name: 'asc' },
        ],
        include: { _count: { select: { categories: { where: { archivedAt: null } } } } },
      });
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        sort_order: r.sortOrder,
        archived: r.archivedAt !== null,
        category_count: r._count.categories,
      }));
    });
  }

  async createStation(
    ctx: AuthContext,
    dto: StationDto,
    origin: RequestOrigin,
  ): Promise<StationPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveAccess(tx, ctx));
        const id = generateId();
        await tx.prepStation.create({
          data: {
            id,
            companyId: ctx.companyId,
            name: dto.name,
            sortOrder: dto.sort_order ?? 0,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_STATION_CHANGED',
          entityType: 'prep_station',
          entityId: id,
          newValues: { name: dto.name },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      });
    } catch (error) {
      if (isUnique(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.stations(ctx);
  }

  async updateStation(
    ctx: AuthContext,
    id: string,
    dto: UpdateStationDto,
    origin: RequestOrigin,
  ): Promise<StationPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveAccess(tx, ctx));
        const before = await tx.prepStation.findFirst({ where: { id } });
        if (!before) throw notFound();
        await tx.prepStation.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.sort_order !== undefined ? { sortOrder: dto.sort_order } : {}),
            ...(dto.archived !== undefined
              ? { archivedAt: dto.archived ? (before.archivedAt ?? new Date()) : null }
              : {}),
          },
        });
        // An archived station sends nothing anywhere: its categories go to every screen.
        if (dto.archived === true) {
          await tx.menuCategory.updateMany({ where: { stationId: id }, data: { stationId: null } });
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_STATION_CHANGED',
          entityType: 'prep_station',
          entityId: id,
          oldValues: { name: before.name, archived: before.archivedAt !== null },
          newValues: { fields: Object.keys(dto).sort() },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      });
    } catch (error) {
      if (isUnique(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.stations(ctx);
  }

  // -------------------------------------------------------------------------
  // Choice groups
  // -------------------------------------------------------------------------

  groups(ctx: AuthContext, archived: boolean): Promise<ChoiceGroupPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.owner) requireAction(access, 'menu.view');
      const rows = await tx.menuOptionGroup.findMany({
        where: archived && access.owner ? {} : { archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: GROUP_INCLUDE,
      });
      return rows.map((r) => groupPayload(r, access.owner));
    });
  }

  async createGroup(
    ctx: AuthContext,
    dto: ChoiceGroupDto,
    origin: RequestOrigin,
  ): Promise<ChoiceGroupPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveAccess(tx, ctx));
        checkGroup(dto);
        await checkDishes(tx, dto);
        const id = generateId();
        await tx.menuOptionGroup.create({
          data: {
            id,
            companyId: ctx.companyId,
            name: dto.name,
            minChoices: dto.min_choices,
            maxChoices: dto.max_choices,
            sortOrder: dto.sort_order ?? 0,
          },
        });
        await tx.menuOptionChoice.createMany({
          data: dto.choices.map((c, index) => ({
            id: generateId(),
            companyId: ctx.companyId,
            groupId: id,
            name: c.name,
            price: c.price,
            available: c.available ?? true,
            menuItemId: c.menu_item_id ?? null,
            sizeId: c.menu_item_id ? (c.size_id ?? null) : null,
            sortOrder: index,
          })),
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_CHOICE_GROUP_CHANGED',
          entityType: 'menu_option_group',
          entityId: id,
          newValues: {
            name: dto.name,
            min: dto.min_choices,
            max: dto.max_choices,
            choices: dto.choices.length,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return groupPayload(
          await tx.menuOptionGroup.findUniqueOrThrow({ where: { id }, include: GROUP_INCLUDE }),
          true,
        );
      });
    } catch (error) {
      if (isUnique(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
  }

  async updateGroup(
    ctx: AuthContext,
    id: string,
    dto: UpdateChoiceGroupDto,
    origin: RequestOrigin,
  ): Promise<ChoiceGroupPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveAccess(tx, ctx));
        checkGroup(dto);
        await checkDishes(tx, dto);
        const before = await tx.menuOptionGroup.findFirst({
          where: { id },
          include: { choices: { where: { archivedAt: null } } },
        });
        if (!before) throw notFound();
        const current = new Map(before.choices.map((c) => [c.id, c]));
        dto.choices.forEach((c, index) => {
          if (c.id !== undefined && !current.has(c.id))
            throw fieldError({ [`choices.${String(index)}.id`]: ['not_found'] });
        });
        await tx.menuOptionGroup.update({
          where: { id },
          data: {
            name: dto.name,
            minChoices: dto.min_choices,
            maxChoices: dto.max_choices,
            ...(dto.sort_order !== undefined ? { sortOrder: dto.sort_order } : {}),
            ...(dto.archived !== undefined
              ? { archivedAt: dto.archived ? (before.archivedAt ?? new Date()) : null }
              : {}),
          },
        });
        const kept = new Set<string>();
        for (const [index, c] of dto.choices.entries()) {
          if (c.id !== undefined) {
            kept.add(c.id);
            await tx.menuOptionChoice.update({
              where: { id: c.id },
              data: {
                name: c.name,
                price: c.price,
                available: c.available ?? true,
                menuItemId: c.menu_item_id ?? null,
                sizeId: c.menu_item_id ? (c.size_id ?? null) : null,
                sortOrder: index,
              },
            });
          } else {
            await tx.menuOptionChoice.create({
              data: {
                id: generateId(),
                companyId: ctx.companyId,
                groupId: id,
                name: c.name,
                price: c.price,
                available: c.available ?? true,
                menuItemId: c.menu_item_id ?? null,
                sizeId: c.menu_item_id ? (c.size_id ?? null) : null,
                sortOrder: index,
              },
            });
          }
        }
        // Removed choices are archived: orders that sold them still name them.
        const removed = before.choices.filter((c) => !kept.has(c.id)).map((c) => c.id);
        if (removed.length > 0) {
          await tx.menuOptionChoice.updateMany({
            where: { id: { in: removed } },
            data: { archivedAt: new Date() },
          });
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_CHOICE_GROUP_CHANGED',
          entityType: 'menu_option_group',
          entityId: id,
          oldValues: {
            name: before.name,
            min: before.minChoices,
            max: before.maxChoices,
            choices: before.choices.length,
          },
          newValues: {
            name: dto.name,
            min: dto.min_choices,
            max: dto.max_choices,
            choices: dto.choices.length,
            removed: removed.length,
            ...(dto.archived !== undefined ? { archived: dto.archived } : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return groupPayload(
          await tx.menuOptionGroup.findUniqueOrThrow({ where: { id }, include: GROUP_INCLUDE }),
          true,
        );
      });
    } catch (error) {
      if (isUnique(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
  }

  /** The groups an item offers, in the order given; the list replaces the old one. */
  setItemGroups(
    ctx: AuthContext,
    itemId: string,
    groupIds: readonly string[],
    origin: RequestOrigin,
  ): Promise<{ readonly group_ids: string[] }> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const item = await tx.menuItem.findFirst({
        where: { id: itemId },
        select: { id: true, groups: { select: { groupId: true } } },
      });
      if (!item) throw notFound();
      if (new Set(groupIds).size !== groupIds.length)
        throw fieldError({ group_ids: ['duplicate'] });
      const found = await tx.menuOptionGroup.findMany({
        where: { id: { in: [...groupIds] }, archivedAt: null },
        select: { id: true },
      });
      if (found.length !== groupIds.length) throw fieldError({ group_ids: ['not_found'] });
      await tx.menuItemOptionGroup.deleteMany({ where: { itemId } });
      if (groupIds.length > 0) {
        await tx.menuItemOptionGroup.createMany({
          data: groupIds.map((groupId, index) => ({
            companyId: ctx.companyId,
            itemId,
            groupId,
            sortOrder: index,
          })),
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'MENU_ITEM_UPDATED',
        entityType: 'menu_item',
        entityId: itemId,
        oldValues: { groups: item.groups.map((g) => g.groupId) },
        newValues: { groups: [...groupIds] },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return { group_ids: [...groupIds] };
    });
  }

  // -------------------------------------------------------------------------
  // What a choice does to stock (phase 2)
  // -------------------------------------------------------------------------

  choiceRecipe(ctx: AuthContext, choiceId: string): Promise<ChoiceRecipePayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      return this.loadChoiceRecipe(tx, choiceId);
    });
  }

  setChoiceRecipe(
    ctx: AuthContext,
    choiceId: string,
    dto: ChoiceRecipeDto,
    origin: RequestOrigin,
  ): Promise<ChoiceRecipePayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const choice = await tx.menuOptionChoice.findFirst({
        where: { id: choiceId },
        select: { id: true },
      });
      if (!choice) throw notFound();
      const seen = new Set<string>();
      const lines = dto.lines.map((line, index) => {
        const qty = parseQuantity(line.quantity);
        if (!qty) throw fieldError({ [`lines.${String(index)}.quantity`]: ['invalid'] });
        if (seen.has(line.product_id))
          throw fieldError({ [`lines.${String(index)}.product_id`]: ['already_taken'] });
        seen.add(line.product_id);
        const replaces = line.replaces_product_id ?? null;
        if (replaces === line.product_id)
          throw fieldError({ [`lines.${String(index)}.replaces_product_id`]: ['same_product'] });
        return { productId: line.product_id, quantity: qty, replaces };
      });
      const ids = [
        ...new Set(lines.flatMap((l) => (l.replaces ? [l.productId, l.replaces] : [l.productId]))),
      ];
      const products = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true },
      });
      const found = new Set(products.map((p) => p.id));
      lines.forEach((line, index) => {
        if (!found.has(line.productId))
          throw fieldError({ [`lines.${String(index)}.product_id`]: ['not_found'] });
        if (line.replaces && !found.has(line.replaces))
          throw fieldError({ [`lines.${String(index)}.replaces_product_id`]: ['not_found'] });
      });
      const before = await tx.menuChoiceRecipeLine.count({ where: { choiceId } });
      await tx.menuChoiceRecipeLine.deleteMany({ where: { choiceId } });
      if (lines.length > 0) {
        await tx.menuChoiceRecipeLine.createMany({
          data: lines.map((line, index) => ({
            id: generateId(),
            companyId: ctx.companyId,
            choiceId,
            productId: line.productId,
            quantity: line.quantity.toString(),
            replacesProductId: line.replaces,
            sortOrder: index,
          })),
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'CAFE_CHOICE_RECIPE_CHANGED',
        entityType: 'menu_option_choice',
        entityId: choiceId,
        oldValues: { lines: before },
        newValues: { lines: lines.length },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.loadChoiceRecipe(tx, choiceId);
    });
  }

  private async loadChoiceRecipe(tx: TenantClient, choiceId: string): Promise<ChoiceRecipePayload> {
    const choice = await tx.menuOptionChoice.findFirst({
      where: { id: choiceId },
      select: { id: true },
    });
    if (!choice) throw notFound();
    const rows = await tx.menuChoiceRecipeLine.findMany({
      where: { choiceId },
      orderBy: { sortOrder: 'asc' },
      include: { product: { select: PRODUCT_SELECT }, replaces: { select: PRODUCT_SELECT } },
    });
    const costs = await productCosts(
      tx,
      rows.map((r) => r.productId),
    );
    const zero = money('0');
    return {
      choice_id: choiceId,
      lines: rows.map((r) => {
        const unit = costs.get(r.productId) ?? zero;
        const qty = quantity(r.quantity);
        return {
          id: r.id,
          product: productRef(r.product),
          quantity: qty.toString(),
          replaces: r.replaces ? productRef(r.replaces) : null,
          unit_cost: unit.toString(),
          cost: unit.rescale(5).multiply(qty, 'none').rescale(2, 'nearest').toString(),
        };
      }),
    };
  }

  // -------------------------------------------------------------------------
  // Stock at the branch (phase 2)
  // -------------------------------------------------------------------------

  /** What the branch's warehouse holds of every product, for the waste, batch and count screens. */
  stockProducts(ctx: AuthContext, branchId: string | undefined): Promise<StockProductPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      this.requireStock(access);
      const { warehouseId } = await this.branchWarehouse(tx, access, branchId);
      const products = await tx.product.findMany({
        where: { deletedAt: null, status: 'active' },
        select: { ...PRODUCT_SELECT, costPrice: true },
        orderBy: { nameEn: 'asc' },
        take: 1000,
      });
      const stock = await tx.productStock.findMany({
        where: { warehouseId, productId: { in: products.map((p) => p.id) } },
        select: { productId: true, quantity: true, averageCost: true },
      });
      const held = new Map(stock.map((s) => [s.productId, s]));
      return products.map((p) => {
        const row = held.get(p.id);
        const qty = row ? quantity(row.quantity) : quantity('0');
        const cost = row && qty.isPositive() ? money(row.averageCost) : money(p.costPrice);
        return {
          ...productRef(p),
          quantity: qty.toString(),
          ...(access.owner ? { unit_cost: cost.toString() } : {}),
        };
      });
    });
  }

  waste(
    ctx: AuthContext,
    branchId: string | undefined,
    date: string | undefined,
  ): Promise<WastePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.owner) requireAction(access, 'stock.waste');
      const branch = await resolveBranch(tx, access, branchId);
      const [from, to] = await this.dayRange(tx, ctx, date);
      const rows = await tx.stockWasteEntry.findMany({
        where: { branchId: branch, createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        include: { product: { select: PRODUCT_SELECT } },
      });
      const names = await userNames(
        tx,
        rows.map((r) => r.createdBy),
      );
      return rows.map((r) => wastePayload(r, names.get(r.createdBy) ?? '', access.owner));
    });
  }

  async logWaste(ctx: AuthContext, dto: WasteDto, origin: RequestOrigin): Promise<WastePayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        if (!access.owner) requireAction(access, 'stock.waste');
        const repeated = await tx.stockWasteEntry.findFirst({
          where: { clientKey: dto.client_key },
          include: { product: { select: PRODUCT_SELECT } },
        });
        if (repeated) {
          const names = await userNames(tx, [repeated.createdBy]);
          return wastePayload(repeated, names.get(repeated.createdBy) ?? '', access.owner);
        }
        const { branchId, warehouseId } = await this.branchWarehouse(tx, access, dto.branch_id);
        const qty = parseQuantity(dto.quantity);
        if (!qty) throw fieldError({ quantity: ['invalid'] });
        const product = await tx.product.findFirst({
          where: { id: dto.product_id, deletedAt: null },
          select: PRODUCT_SELECT,
        });
        if (!product) throw fieldError({ product_id: ['not_found'] });
        const id = generateId();
        const locked = await this.lockAt(tx, ctx, warehouseId, [product.id]);
        const unitCost = costAt(locked.balances, locked.products, product.id, warehouseId);
        await this.post(tx, ctx, locked.balances, [
          {
            productId: product.id,
            warehouseId,
            type: 'damage',
            quantity: qty.negate(),
            unitCost,
            reason: `waste:${dto.reason}`,
            referenceType: 'stock_waste',
            referenceId: id,
          },
        ]);
        const row = await tx.stockWasteEntry.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            warehouseId,
            productId: product.id,
            quantity: qty.toString(),
            reason: dto.reason,
            note: dto.note?.trim() || null,
            unitCost: unitCost.toString(),
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
          include: { product: { select: PRODUCT_SELECT } },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_WASTE_LOGGED',
          entityType: 'stock_waste_entry',
          entityId: id,
          newValues: {
            branch_id: branchId,
            product_id: product.id,
            quantity: qty.toString(),
            reason: dto.reason,
            cost: lineCost(unitCost, qty).toString(),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        const names = await userNames(tx, [ctx.userId]);
        return wastePayload(row, names.get(ctx.userId) ?? '', access.owner);
      });
    } catch (error) {
      // The same tap twice at once: the key kept one entry.
      if (isUnique(error)) {
        return this.tenant(ctx, async (tx) => {
          const access = await resolveAccess(tx, ctx);
          const row = await tx.stockWasteEntry.findFirst({
            where: { clientKey: dto.client_key },
            include: { product: { select: PRODUCT_SELECT } },
          });
          if (!row) throw error;
          const names = await userNames(tx, [row.createdBy]);
          return wastePayload(row, names.get(row.createdBy) ?? '', access.owner);
        });
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Batch prep (phase 2)
  // -------------------------------------------------------------------------

  prepRecipes(ctx: AuthContext): Promise<PrepRecipePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.owner) requireAction(access, 'stock.batch');
      const rows = await tx.prepRecipe.findMany({
        where: access.owner ? {} : { archivedAt: null },
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
        include: {
          product: { select: PRODUCT_SELECT },
          lines: {
            orderBy: { sortOrder: 'asc' },
            include: { product: { select: PRODUCT_SELECT } },
          },
        },
      });
      const costs = access.owner
        ? await productCosts(
            tx,
            rows.flatMap((r) => r.lines.map((l) => l.productId)),
          )
        : new Map<string, Decimal>();
      return rows.map((r) => ({
        id: r.id,
        product: productRef(r.product),
        yield: quantity(r.yield).toString(),
        note: r.note,
        archived: r.archivedAt !== null,
        lines: r.lines.map((l) => ({
          product: productRef(l.product),
          quantity: quantity(l.quantity).toString(),
        })),
        ...(access.owner
          ? {
              batch_cost: Decimal.sum(
                r.lines.map((l) =>
                  lineCost(costs.get(l.productId) ?? money('0'), quantity(l.quantity)),
                ),
                2,
              ).toString(),
            }
          : {}),
      }));
    });
  }

  async savePrepRecipe(
    ctx: AuthContext,
    id: string | null,
    dto: PrepRecipeDto | UpdatePrepRecipeDto,
    origin: RequestOrigin,
  ): Promise<PrepRecipePayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveAccess(tx, ctx));
        const made = parseQuantity(dto.yield);
        if (!made) throw fieldError({ yield: ['invalid'] });
        const seen = new Set<string>();
        const lines = dto.lines.map((line, index) => {
          const qty = parseQuantity(line.quantity);
          if (!qty) throw fieldError({ [`lines.${String(index)}.quantity`]: ['invalid'] });
          if (line.product_id === dto.product_id)
            throw fieldError({ [`lines.${String(index)}.product_id`]: ['same_product'] });
          if (seen.has(line.product_id))
            throw fieldError({ [`lines.${String(index)}.product_id`]: ['already_taken'] });
          seen.add(line.product_id);
          return { productId: line.product_id, quantity: qty };
        });
        const ids = [dto.product_id, ...lines.map((l) => l.productId)];
        const products = await tx.product.findMany({
          where: { id: { in: ids }, deletedAt: null },
          select: { id: true },
        });
        const found = new Set(products.map((p) => p.id));
        if (!found.has(dto.product_id)) throw fieldError({ product_id: ['not_found'] });
        lines.forEach((line, index) => {
          if (!found.has(line.productId))
            throw fieldError({ [`lines.${String(index)}.product_id`]: ['not_found'] });
        });
        const recipeId = id ?? generateId();
        if (id === null) {
          await tx.prepRecipe.create({
            data: {
              id: recipeId,
              companyId: ctx.companyId,
              productId: dto.product_id,
              yield: made.toString(),
              note: dto.note?.trim() || null,
            },
          });
        } else {
          const before = await tx.prepRecipe.findFirst({ where: { id } });
          if (!before) throw notFound();
          const archived = 'archived' in dto ? dto.archived : undefined;
          await tx.prepRecipe.update({
            where: { id },
            data: {
              productId: dto.product_id,
              yield: made.toString(),
              note: dto.note?.trim() || null,
              ...(archived !== undefined
                ? { archivedAt: archived ? (before.archivedAt ?? new Date()) : null }
                : {}),
            },
          });
          await tx.prepRecipeLine.deleteMany({ where: { recipeId: id } });
        }
        await tx.prepRecipeLine.createMany({
          data: lines.map((line, index) => ({
            id: generateId(),
            companyId: ctx.companyId,
            recipeId,
            productId: line.productId,
            quantity: line.quantity.toString(),
            sortOrder: index,
          })),
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_PREP_RECIPE_CHANGED',
          entityType: 'prep_recipe',
          entityId: recipeId,
          newValues: { product_id: dto.product_id, yield: made.toString(), lines: lines.length },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      });
    } catch (error) {
      if (isUnique(error)) throw fieldError({ product_id: ['already_taken'] });
      throw error;
    }
    return this.prepRecipes(ctx);
  }

  batches(
    ctx: AuthContext,
    branchId: string | undefined,
    date: string | undefined,
  ): Promise<BatchPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.owner) requireAction(access, 'stock.batch');
      const branch = await resolveBranch(tx, access, branchId);
      const [from, to] = await this.dayRange(tx, ctx, date);
      const rows = await tx.prepBatch.findMany({
        where: { branchId: branch, createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        include: { product: { select: PRODUCT_SELECT } },
      });
      const names = await userNames(
        tx,
        rows.map((r) => r.createdBy),
      );
      return rows.map((r) => batchPayload(r, names.get(r.createdBy) ?? '', access.owner));
    });
  }

  async makeBatch(ctx: AuthContext, dto: BatchDto, origin: RequestOrigin): Promise<BatchPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        if (!access.owner) requireAction(access, 'stock.batch');
        const repeated = await tx.prepBatch.findFirst({
          where: { clientKey: dto.client_key },
          include: { product: { select: PRODUCT_SELECT } },
        });
        if (repeated) {
          const names = await userNames(tx, [repeated.createdBy]);
          return batchPayload(repeated, names.get(repeated.createdBy) ?? '', access.owner);
        }
        const { branchId, warehouseId } = await this.branchWarehouse(tx, access, dto.branch_id);
        const batches = parseQuantity(dto.batches);
        if (!batches) throw fieldError({ batches: ['invalid'] });
        const recipe = await tx.prepRecipe.findFirst({
          where: { id: dto.recipe_id, archivedAt: null },
          include: { lines: true },
        });
        if (!recipe) throw fieldError({ recipe_id: ['not_found'] });
        const { use, made } = batchUse(
          recipe.lines.map((l) => ({ productId: l.productId, quantity: quantity(l.quantity) })),
          quantity(recipe.yield),
          batches,
        );
        if (!made.isPositive()) throw fieldError({ batches: ['too_small'] });
        const id = generateId();
        const locked = await this.lockAt(tx, ctx, warehouseId, [recipe.productId, ...use.keys()]);
        let inputCost = money('0');
        const entries: LedgerEntry[] = [];
        for (const [productId, amount] of [...use].sort(([a], [b]) => a.localeCompare(b))) {
          if (!amount.isPositive()) continue;
          const unit = costAt(locked.balances, locked.products, productId, warehouseId);
          inputCost = inputCost.add(lineCost(unit, amount));
          entries.push({
            productId,
            warehouseId,
            type: 'manual_removal',
            quantity: amount.negate(),
            unitCost: unit,
            reason: 'batch_prep',
            referenceType: 'prep_batch',
            referenceId: id,
          });
        }
        entries.push({
          productId: recipe.productId,
          warehouseId,
          type: 'manual_addition',
          quantity: made,
          unitCost: unitCostOf(inputCost, made),
          reason: 'batch_prep',
          referenceType: 'prep_batch',
          referenceId: id,
        });
        await this.post(tx, ctx, locked.balances, entries);
        const row = await tx.prepBatch.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            warehouseId,
            recipeId: recipe.id,
            productId: recipe.productId,
            batches: batches.toString(),
            made: made.toString(),
            cost: inputCost.toString(),
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
          include: { product: { select: PRODUCT_SELECT } },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_BATCH_MADE',
          entityType: 'prep_batch',
          entityId: id,
          newValues: {
            branch_id: branchId,
            recipe_id: recipe.id,
            batches: batches.toString(),
            made: made.toString(),
            cost: inputCost.toString(),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        const names = await userNames(tx, [ctx.userId]);
        return batchPayload(row, names.get(ctx.userId) ?? '', access.owner);
      });
    } catch (error) {
      if (isUnique(error)) {
        return this.tenant(ctx, async (tx) => {
          const access = await resolveAccess(tx, ctx);
          const row = await tx.prepBatch.findFirst({
            where: { clientKey: dto.client_key },
            include: { product: { select: PRODUCT_SELECT } },
          });
          if (!row) throw error;
          const names = await userNames(tx, [row.createdBy]);
          return batchPayload(row, names.get(row.createdBy) ?? '', access.owner);
        });
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Stock counts (phase 2)
  // -------------------------------------------------------------------------

  counts(ctx: AuthContext, branchId: string | undefined): Promise<CountPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'stock.count');
      const branch = await resolveBranch(tx, access, branchId);
      const rows = await tx.stockCount.findMany({
        where: { branchId: branch },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true },
      });
      const out: CountPayload[] = [];
      for (const row of rows) out.push(await this.loadCount(tx, row.id));
      return out;
    });
  }

  async count(ctx: AuthContext, dto: StockCountDto, origin: RequestOrigin): Promise<CountPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireAction(access, 'stock.count');
        const repeated = await tx.stockCount.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        });
        if (repeated) return this.loadCount(tx, repeated.id);
        const { branchId, warehouseId } = await this.branchWarehouse(tx, access, dto.branch_id);
        const seen = new Set<string>();
        const lines = dto.lines.map((line, index) => {
          if (seen.has(line.product_id))
            throw fieldError({ [`lines.${String(index)}.product_id`]: ['duplicate'] });
          seen.add(line.product_id);
          let counted: Decimal;
          try {
            counted = Decimal.parse(line.counted, 3);
          } catch {
            throw fieldError({ [`lines.${String(index)}.counted`]: ['invalid'] });
          }
          if (counted.isNegative())
            throw fieldError({ [`lines.${String(index)}.counted`]: ['invalid'] });
          return { productId: line.product_id, counted };
        });
        const products = await tx.product.findMany({
          where: { id: { in: [...seen] }, deletedAt: null },
          select: { id: true },
        });
        const found = new Set(products.map((p) => p.id));
        lines.forEach((line, index) => {
          if (!found.has(line.productId))
            throw fieldError({ [`lines.${String(index)}.product_id`]: ['not_found'] });
        });
        const id = generateId();
        const locked = await this.lockAt(
          tx,
          ctx,
          warehouseId,
          lines.map((l) => l.productId),
        );
        const recorded = lines.map((line) => {
          const balance = locked.balances.get(`${line.productId}|${warehouseId}`);
          const expected = balance ? balance.quantity : quantity('0');
          const unit = costAt(locked.balances, locked.products, line.productId, warehouseId);
          return { ...line, expected, unit };
        });
        const entries: LedgerEntry[] = recorded
          .filter((l) => !l.counted.equals(l.expected))
          .sort((a, b) => a.productId.localeCompare(b.productId))
          .map((l) => ({
            productId: l.productId,
            warehouseId,
            type: 'adjustment' as const,
            quantity: l.counted.subtract(l.expected),
            unitCost: l.unit,
            reason: 'stock_count',
            referenceType: 'stock_count',
            referenceId: id,
          }));
        // The books are set to what was found, so the balance can never go below zero here.
        if (entries.length > 0) await this.post(tx, ctx, locked.balances, entries, 'allow');
        await tx.stockCount.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            warehouseId,
            note: dto.note?.trim() || null,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        await tx.stockCountLine.createMany({
          data: recorded.map((l) => ({
            id: generateId(),
            companyId: ctx.companyId,
            countId: id,
            productId: l.productId,
            expected: l.expected.toString(),
            counted: l.counted.toString(),
            unitCost: l.unit.toString(),
          })),
        });
        const value = recorded.reduce(
          (sum, l) => sum.add(countGap(l.expected, l.counted, l.unit).value),
          money('0'),
        );
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'CAFE_STOCK_COUNTED',
          entityType: 'stock_count',
          entityId: id,
          newValues: {
            branch_id: branchId,
            products: recorded.length,
            changed: entries.length,
            gap_value: value.toString(),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.loadCount(tx, id);
      });
    } catch (error) {
      if (isUnique(error)) {
        return this.tenant(ctx, async (tx) => {
          const row = await tx.stockCount.findFirst({
            where: { clientKey: dto.client_key },
            select: { id: true },
          });
          if (!row) throw error;
          return this.loadCount(tx, row.id);
        });
      }
      throw error;
    }
  }

  private async loadCount(tx: TenantClient, id: string): Promise<CountPayload> {
    const row = await tx.stockCount.findFirst({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        lines: { include: { product: { select: PRODUCT_SELECT } } },
      },
    });
    if (!row) throw notFound();
    const names = await userNames(tx, [row.createdBy]);
    let total = money('0');
    const lines = row.lines
      .map((l) => {
        const gap = countGap(quantity(l.expected), quantity(l.counted), money(l.unitCost));
        total = total.add(gap.value);
        return {
          product: productRef(l.product),
          expected: quantity(l.expected).toString(),
          counted: quantity(l.counted).toString(),
          gap: gap.gap.toString(),
          value: gap.value.toString(),
        };
      })
      .sort((a, b) => a.product.name_en.localeCompare(b.product.name_en));
    return {
      id: row.id,
      branch: row.branch,
      note: row.note,
      by: names.get(row.createdBy) ?? '',
      at: row.createdAt.toISOString(),
      lines,
      gap_value: total.toString(),
    };
  }

  // -------------------------------------------------------------------------
  // Cost per drink (phase 2)
  // -------------------------------------------------------------------------

  costs(ctx: AuthContext, query: CostQueryDto): Promise<CostReportPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireOwner(access);
      const fromDate = parseCalendarDate(query.from);
      const toDate = parseCalendarDate(query.to);
      if (!fromDate) throw fieldError({ from: ['invalid'] });
      if (!toDate) throw fieldError({ to: ['invalid'] });
      if (query.to < query.from) throw fieldError({ to: ['invalid'] });
      const zone = await timeZone(tx, ctx.companyId);
      const from = instantAt(fromDate, 0, zone);
      const to = instantAt(nextDay(toDate), 0, zone);
      const branch = query.branch_id ? { branchId: query.branch_id } : {};
      const orders = await tx.restaurantOrder.findMany({
        where: { ...branch, createdAt: { gte: from, lt: to }, status: { not: 'cancelled' } },
        select: {
          subtotal: true,
          discount: true,
          service: true,
          total: true,
          taxRate: true,
          items: {
            where: { comboOf: null },
            select: { name: true, sizeName: true, quantity: true, lineTotal: true, cost: true },
          },
        },
      });
      const zero = money('0');
      const rows = new Map<
        string,
        {
          name: string;
          size: string | null;
          units: number;
          sales: Decimal;
          cost: Decimal;
          costed: number;
        }
      >();
      for (const order of orders) {
        // VAT inside the total (the cafe setting) is taken out of each line's sales.
        const inside = money(order.total).equals(
          money(order.subtotal).subtract(money(order.discount)).add(money(order.service)),
        );
        for (const line of order.items) {
          const key = `${line.name}|${line.sizeName ?? ''}`;
          const entry = rows.get(key) ?? {
            name: line.name,
            size: line.sizeName,
            units: 0,
            sales: zero,
            cost: zero,
            costed: 0,
          };
          const gross = money(line.lineTotal);
          entry.units += line.quantity;
          entry.sales = entry.sales.add(
            inside ? gross.subtract(taxInside(gross, money(order.taxRate))) : gross,
          );
          if (line.cost !== null) {
            entry.cost = entry.cost.add(money(line.cost));
            entry.costed += line.quantity;
          }
          rows.set(key, entry);
        }
      }
      const items = [...rows.values()]
        .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name))
        .map((r) => ({
          name: r.name,
          size_name: r.size,
          units: r.units,
          sales: r.sales.toString(),
          cost: r.cost.toString(),
          cost_per_unit:
            r.costed > 0
              ? r.cost
                  .rescale(4)
                  .divideByInteger(r.costed, 'nearest')
                  .rescale(2, 'nearest')
                  .toString()
              : null,
          margin_percent: r.costed === r.units ? margin(r.sales, r.cost) : null,
          unknown_units: r.units - r.costed,
        }));
      const sales = Decimal.sum(
        [...rows.values()].map((r) => r.sales),
        2,
      );
      const cost = Decimal.sum(
        [...rows.values()].map((r) => r.cost),
        2,
      );
      const waste = await tx.stockWasteEntry.findMany({
        where: { ...branch, createdAt: { gte: from, lt: to } },
        select: { quantity: true, unitCost: true },
      });
      const counts = await tx.stockCountLine.findMany({
        where: { count: { ...branch, createdAt: { gte: from, lt: to } } },
        select: { expected: true, counted: true, unitCost: true },
      });
      return {
        from: query.from,
        to: query.to,
        items,
        totals: {
          sales: sales.toString(),
          cost: cost.toString(),
          margin_percent: margin(sales, cost),
          waste: Decimal.sum(
            waste.map((w) => lineCost(money(w.unitCost), quantity(w.quantity))),
            2,
          ).toString(),
          count_gap: Decimal.sum(
            counts.map(
              (c) => countGap(quantity(c.expected), quantity(c.counted), money(c.unitCost)).value,
            ),
            2,
          ).toString(),
        },
      };
    });
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private requireStock(access: RestaurantAccess): void {
    if (access.owner) return;
    if (!['stock.waste', 'stock.batch', 'stock.count'].some((a) => can(access, a as 'stock.waste')))
      requireAction(access, 'stock.waste');
  }

  /** The branch the work is for, and the warehouse it draws from (422 without one). */
  private async branchWarehouse(
    tx: TenantClient,
    access: RestaurantAccess,
    requested: string | undefined,
  ): Promise<{ branchId: string; warehouseId: string }> {
    const branchId = await resolveBranch(tx, access, requested);
    const branch = await tx.restaurantBranch.findFirstOrThrow({
      where: { id: branchId },
      select: { warehouseId: true },
    });
    if (!branch.warehouseId) throw fieldError({ branch: ['warehouse_required'] });
    return { branchId, warehouseId: branch.warehouseId };
  }

  private async lockAt(
    tx: TenantClient,
    ctx: AuthContext,
    warehouseId: string,
    productIds: readonly string[],
  ): Promise<{
    products: Awaited<ReturnType<StockLedgerService['lockProducts']>>;
    balances: Map<string, LockedBalance>;
  }> {
    const ids = [...new Set(productIds)];
    const products = await this.ledger.lockProducts(tx, ids);
    const balances = await this.ledger.lock(
      tx,
      ctx.companyId,
      ids.map((productId) => ({ productId, warehouseId })),
    );
    return { products, balances };
  }

  private async post(
    tx: TenantClient,
    ctx: AuthContext,
    balances: Map<string, LockedBalance>,
    entries: readonly LedgerEntry[],
    policy?: 'allow' | 'refuse',
  ): Promise<void> {
    const company = await tx.company.findFirstOrThrow({ select: { allowNegativeStock: true } });
    await this.ledger.post(
      tx,
      ctx.companyId,
      ctx.userId,
      balances,
      entries,
      new Date(),
      policy ?? (company.allowNegativeStock ? 'allow' : 'refuse'),
    );
  }

  /** One calendar day in the company's time zone, today when none is given. */
  private async dayRange(
    tx: TenantClient,
    ctx: AuthContext,
    date: string | undefined,
  ): Promise<[Date, Date]> {
    const zone = await timeZone(tx, ctx.companyId);
    const day = date ? parseCalendarDate(date) : calendarDateIn(new Date(), zone);
    if (!day) throw fieldError({ date: ['invalid'] });
    return [instantAt(day, 0, zone), instantAt(nextDay(day), 0, zone)];
  }
}

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

/** The cafe settings; a company without a row is a restaurant as before. */
export async function cafeSettings(
  tx: TenantClient,
  companyId: string,
): Promise<CafeSettingsPayload> {
  const row = await tx.restaurantSettings.findUnique({ where: { companyId } });
  return {
    counter_first: row?.counterFirst ?? false,
    prices_include_tax: row?.pricesIncludeTax ?? false,
    tips: row?.tips ?? false,
    discount_limit: row?.discountLimit ? money(row.discountLimit).toString() : null,
  };
}

export async function timeZone(tx: TenantClient, companyId: string): Promise<string> {
  const company = await tx.company.findUnique({
    where: { id: companyId },
    select: { timezone: true },
  });
  return company?.timezone ?? 'Africa/Cairo';
}

export async function userNames(
  tx: TenantClient,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await tx.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
  });
  return new Map(
    users.map((u) => [
      u.id,
      u.employee ? `${u.employee.firstName} ${u.employee.lastName}`.trim() : u.email,
    ]),
  );
}

/** What a product costs at a location now: its average there, else its cost price. */
function costAt(
  balances: Map<string, LockedBalance>,
  products: Awaited<ReturnType<StockLedgerService['lockProducts']>>,
  productId: string,
  warehouseId: string,
): Decimal {
  const balance = balances.get(`${productId}|${warehouseId}`);
  if (balance && balance.quantity.isPositive()) return balance.averageCost;
  return products.get(productId)?.costPrice ?? money('0');
}

function lineCost(unit: Decimal, qty: Decimal): Decimal {
  return unit.rescale(5).multiply(qty, 'none').rescale(2, 'nearest');
}

function margin(sales: Decimal, cost: Decimal): string | null {
  if (!sales.isPositive()) return null;
  return sales
    .subtract(cost)
    .rescale(4)
    .multiplyByInteger(100)
    .divide(sales, 'nearest')
    .rescale(1, 'nearest')
    .toString();
}

function wastePayload(
  row: Prisma.StockWasteEntryGetPayload<{
    include: { product: { select: typeof PRODUCT_SELECT } };
  }>,
  by: string,
  owner: boolean,
): WastePayload {
  const qty = quantity(row.quantity);
  return {
    id: row.id,
    product: productRef(row.product),
    quantity: qty.toString(),
    reason: row.reason as WasteReason,
    note: row.note,
    ...(owner ? { cost: lineCost(money(row.unitCost), qty).toString() } : {}),
    by,
    at: row.createdAt.toISOString(),
  };
}

function batchPayload(
  row: Prisma.PrepBatchGetPayload<{ include: { product: { select: typeof PRODUCT_SELECT } } }>,
  by: string,
  owner: boolean,
): BatchPayload {
  return {
    id: row.id,
    recipe_id: row.recipeId,
    product: productRef(row.product),
    batches: quantity(row.batches).toString(),
    made: quantity(row.made).toString(),
    ...(owner ? { cost: money(row.cost).toString() } : {}),
    by,
    at: row.createdAt.toISOString(),
  };
}

/** A combo's parts are dishes on the menu; one sold in sizes says which size. */
async function checkDishes(tx: TenantClient, dto: ChoiceGroupDto): Promise<void> {
  const ids = [...new Set(dto.choices.flatMap((c) => (c.menu_item_id ? [c.menu_item_id] : [])))];
  if (ids.length === 0) return;
  const dishes = await tx.menuItem.findMany({
    where: { id: { in: ids }, archivedAt: null },
    select: { id: true, sizes: { select: { id: true } } },
  });
  dto.choices.forEach((c, index) => {
    if (!c.menu_item_id) return;
    const dish = dishes.find((d) => d.id === c.menu_item_id);
    if (!dish) throw fieldError({ [`choices.${String(index)}.menu_item_id`]: ['not_found'] });
    const size = c.size_id ?? null;
    if (dish.sizes.length > 0 && size === null)
      throw fieldError({ [`choices.${String(index)}.size_id`]: ['required'] });
    if (size !== null && !dish.sizes.some((s) => s.id === size))
      throw fieldError({ [`choices.${String(index)}.size_id`]: ['not_found'] });
  });
}

function checkGroup(dto: ChoiceGroupDto): void {
  const problem = groupRuleProblem(dto.min_choices, dto.max_choices);
  if (problem) throw fieldError({ max_choices: [problem as 'invalid' | 'min_above_max'] });
  if (dto.min_choices > dto.choices.length) throw fieldError({ min_choices: ['too_many'] });
  const names = new Set<string>();
  dto.choices.forEach((c, index) => {
    const key = c.name.trim().toLowerCase();
    if (names.has(key)) throw fieldError({ [`choices.${String(index)}.name`]: ['already_taken'] });
    names.add(key);
  });
}
