/**
 * 1to1OS Business — Restaurants & Cafés: the visual menu — categories, items
 * with their photo, sizes, extras, customizations, ingredients and recipe.
 *
 * Only the owner changes the menu. The cashier reads it (the POS), without
 * the recipe; kitchen staff do not read the menu at all in this phase.
 *
 * Photos are checked by their bytes (PNG or JPEG, never SVG), stored under
 * the company's own prefix in the private bucket, and streamed back with
 * nosniff. A replaced photo is deleted.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { Prisma, PrismaClient, TenantClient } from '@ufuq/db';
import type { Readable } from 'node:stream';

import { OBJECT_STORAGE } from '../attachments/object-storage.js';
import type { ObjectStorage } from '../attachments/object-storage.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { inspectLogo } from '../business-identity/identity-rules.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import { can, requireAction, requireOwner, resolveAccess } from './restaurant-access.js';
import type {
  CategoryDto,
  CreateItemDto,
  OptionDto,
  RecipeDto,
  SizeDto,
  UpdateCategoryDto,
  UpdateItemDto,
} from './restaurant.dto.js';
import { money } from './restaurant-rules.js';
import { minutesToChange, offerFor } from './offer-rules.js';
import type { Offer } from './offer-rules.js';
import { offersAt } from './offers.js';
import { choiceSellable } from './orders.service.js';
import { productCosts, recipesOf } from './recipe-costs.js';
import { marginPercent, recipeCost, recipeFor } from './recipe-rules.js';
import { parseQuantity, quantity } from '../warehouse/warehouse-rules.js';

export const MAX_MENU_IMAGE_BYTES = 2 * 1024 * 1024;

export interface UploadedPart {
  readonly buffer: Buffer;
  readonly size: number;
}

export interface MenuCategoryPayload {
  readonly id: string;
  readonly name: string;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly item_count: number;
  /** Cafe: where its items are made; null: every station. */
  readonly station_id: string | null;
}

/** Cafe: a choice group as the till uses it. */
export interface MenuItemGroup {
  readonly id: string;
  readonly name: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly available: boolean;
    /** A combo's part: the dish it stands for. */
    readonly menu_item_id: string | null;
  }[];
}

export interface MenuItemPayload {
  readonly id: string;
  readonly category_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly price: string;
  /** The timed offer it gets now; prices here are always the full ones. */
  readonly offer: { readonly name: string; readonly percent: string } | null;
  readonly available: boolean;
  readonly sort_order: number;
  readonly archived: boolean;
  /** Null without a photo; the version changes whenever the photo does. */
  readonly image_version: number | null;
  readonly sizes: readonly { readonly id: string; readonly name: string; readonly price: string }[];
  readonly options: readonly {
    readonly id: string;
    readonly kind: 'extra' | 'customization';
    readonly name: string;
    readonly price: string;
  }[];
  /** Cafe: the item's choice groups, in the till's order. */
  readonly groups: readonly MenuItemGroup[];
  /** Owner only — absent for the cashier. */
  readonly ingredients?: string | null;
  readonly recipe?: string | null;
  readonly prep_instructions?: string | null;
  readonly eta_item_code?: string | null;
}

export interface MenuPayload {
  readonly categories: readonly MenuCategoryPayload[];
  readonly items: readonly MenuItemPayload[];
  readonly can_manage: boolean;
  /** Minutes until an offer starts or ends; null when none is set. */
  readonly offers_change_in: number | null;
}

/** Phase R2 — an item's recipe with today's costs (owner only). */
export interface RecipePayload {
  readonly item_id: string;
  readonly lines: readonly {
    readonly id: string;
    /** Null: the item's recipe; else that size's own. */
    readonly size_id: string | null;
    readonly product: {
      readonly id: string;
      readonly name_ar: string;
      readonly name_en: string;
      readonly sku: string;
      readonly unit: string;
    };
    readonly quantity: string;
    readonly unit_cost: string;
    readonly cost: string;
  }[];
  /** One row per size (or one row for an item without sizes). */
  readonly costs: readonly {
    readonly size_id: string | null;
    readonly size_name: string | null;
    readonly price: string;
    /** Null without a recipe. */
    readonly cost: string | null;
    readonly margin_percent: string | null;
  }[];
}

export interface ImageStream {
  readonly stream: Readable;
  readonly contentType: string;
}

const ITEM_INCLUDE = {
  sizes: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] },
  options: { orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }] },
  groups: {
    where: { group: { archivedAt: null } },
    orderBy: { sortOrder: 'asc' },
    include: {
      group: {
        include: {
          choices: {
            where: { archivedAt: null },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            include: { menuItem: { select: { available: true, archivedAt: true } } },
          },
        },
      },
    },
  },
} as const satisfies Prisma.MenuItemInclude;

type ItemRow = Prisma.MenuItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

function itemPayload(
  row: ItemRow,
  owner: boolean,
  running: readonly Offer[] = [],
): MenuItemPayload {
  const offer = offerFor(running, row);
  return {
    id: row.id,
    category_id: row.categoryId,
    name: row.name,
    description: row.description,
    price: money(row.price).toString(),
    offer: offer ? { name: offer.name, percent: offer.percent.toString() } : null,
    available: row.available,
    sort_order: row.sortOrder,
    archived: row.archivedAt !== null,
    image_version: row.imageKey ? row.imageVersion : null,
    sizes: row.sizes.map((s) => ({ id: s.id, name: s.name, price: money(s.price).toString() })),
    options: row.options.map((o) => ({
      id: o.id,
      kind: o.kind,
      name: o.name,
      price: money(o.price).toString(),
    })),
    groups: row.groups.map((g) => ({
      id: g.group.id,
      name: g.group.name,
      min_choices: g.group.minChoices,
      max_choices: g.group.maxChoices,
      choices: g.group.choices.map((c) => ({
        id: c.id,
        name: c.name,
        price: money(c.price).toString(),
        available: choiceSellable(c),
        menu_item_id: c.menuItemId,
      })),
    })),
    ...(owner
      ? {
          ingredients: row.ingredients,
          recipe: row.recipe,
          prep_instructions: row.prepInstructions,
          eta_item_code: row.etaItemCode,
        }
      : {}),
  };
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

@Injectable()
export class RestaurantMenuService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {
    super(prisma, audit);
  }

  menu(ctx: AuthContext, includeArchived: boolean): Promise<MenuPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'menu.view');
      return this.load(tx, ctx.companyId, access.owner, includeArchived && access.owner);
    });
  }

  private async load(
    tx: TenantClient,
    companyId: string,
    owner: boolean,
    includeArchived: boolean,
  ): Promise<MenuPayload> {
    const categories = await tx.menuCategory.findMany({
      where: includeArchived ? {} : { archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { items: { where: { archivedAt: null } } } } },
    });
    const items = await tx.menuItem.findMany({
      where: includeArchived ? {} : { archivedAt: null, category: { archivedAt: null } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: ITEM_INCLUDE,
    });
    const offers = await offersAt(tx, companyId, new Date());
    return {
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        sort_order: c.sortOrder,
        archived: c.archivedAt !== null,
        item_count: c._count.items,
        station_id: c.stationId,
      })),
      items: items.map((row) => itemPayload(row, owner, offers.running)),
      can_manage: owner,
      offers_change_in: minutesToChange(offers.all, offers.now),
    };
  }

  // -------------------------------------------------------------------------
  // Categories
  // -------------------------------------------------------------------------

  createCategory(ctx: AuthContext, dto: CategoryDto, origin: RequestOrigin): Promise<MenuPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      await this.uniqueCategory(tx, dto.name, null);
      if (dto.station_id) await this.station(tx, dto.station_id);
      const id = generateId();
      const last = await tx.menuCategory.aggregate({ _max: { sortOrder: true } });
      await tx.menuCategory.create({
        data: {
          id,
          companyId: ctx.companyId,
          name: dto.name,
          sortOrder: dto.sort_order ?? (last._max.sortOrder ?? 0) + 1,
          stationId: dto.station_id ?? null,
        },
      });
      await this.auditCategory(tx, ctx, id, { created: dto.name }, origin);
      return this.load(tx, ctx.companyId, true, true);
    });
  }

  updateCategory(
    ctx: AuthContext,
    id: string,
    dto: UpdateCategoryDto,
    origin: RequestOrigin,
  ): Promise<MenuPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const before = await tx.menuCategory.findFirst({ where: { id } });
      if (!before) throw notFound();
      if (dto.name !== undefined) await this.uniqueCategory(tx, dto.name, id);
      if (dto.station_id) await this.station(tx, dto.station_id);
      await tx.menuCategory.update({
        where: { id },
        data: {
          ...(dto.station_id !== undefined ? { stationId: dto.station_id } : {}),
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.sort_order !== undefined ? { sortOrder: dto.sort_order } : {}),
          ...(dto.archived !== undefined
            ? { archivedAt: dto.archived ? (before.archivedAt ?? new Date()) : null }
            : {}),
        },
      });
      await this.auditCategory(tx, ctx, id, { fields: Object.keys(dto).sort() }, origin);
      return this.load(tx, ctx.companyId, true, true);
    });
  }

  private async station(tx: TenantClient, id: string): Promise<void> {
    const found = await tx.prepStation.findFirst({
      where: { id, archivedAt: null },
      select: { id: true },
    });
    if (!found) throw fieldError({ station_id: ['not_found'] });
  }

  private async uniqueCategory(
    tx: TenantClient,
    value: string,
    exceptId: string | null,
  ): Promise<void> {
    const clash = await tx.menuCategory.findFirst({
      where: {
        name: { equals: value, mode: 'insensitive' },
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw fieldError({ name: ['already_taken'] });
  }

  private async auditCategory(
    tx: TenantClient,
    ctx: AuthContext,
    id: string,
    values: Prisma.InputJsonObject,
    origin: RequestOrigin,
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action: 'MENU_CATEGORY_CHANGED',
      entityType: 'menu_category',
      entityId: id,
      newValues: values,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    });
  }

  // -------------------------------------------------------------------------
  // Items
  // -------------------------------------------------------------------------

  createItem(
    ctx: AuthContext,
    dto: CreateItemDto,
    origin: RequestOrigin,
  ): Promise<MenuItemPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      await this.category(tx, dto.category_id);
      const id = generateId();
      await tx.menuItem.create({
        data: {
          id,
          companyId: ctx.companyId,
          categoryId: dto.category_id,
          name: dto.name,
          description: dto.description ?? null,
          price: dto.price,
          ingredients: dto.ingredients ?? null,
          recipe: dto.recipe ?? null,
          prepInstructions: dto.prep_instructions ?? null,
          etaItemCode: dto.eta_item_code ?? null,
          available: dto.available ?? true,
          sortOrder: dto.sort_order ?? 0,
          createdBy: ctx.userId,
        },
      });
      await this.replaceChoices(tx, ctx, id, dto.sizes ?? [], dto.options ?? []);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'MENU_ITEM_CREATED',
        entityType: 'menu_item',
        entityId: id,
        newValues: { name: dto.name, price: dto.price, category_id: dto.category_id },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.item(tx, id);
    });
  }

  updateItem(
    ctx: AuthContext,
    id: string,
    dto: UpdateItemDto,
    origin: RequestOrigin,
  ): Promise<MenuItemPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const before = await tx.menuItem.findFirst({ where: { id } });
      if (!before) throw notFound();
      if (dto.category_id !== undefined) await this.category(tx, dto.category_id);
      await tx.menuItem.update({
        where: { id },
        data: {
          ...(dto.category_id !== undefined ? { categoryId: dto.category_id } : {}),
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.price !== undefined ? { price: dto.price } : {}),
          ...(dto.ingredients !== undefined ? { ingredients: dto.ingredients } : {}),
          ...(dto.recipe !== undefined ? { recipe: dto.recipe } : {}),
          ...(dto.prep_instructions !== undefined
            ? { prepInstructions: dto.prep_instructions }
            : {}),
          ...(dto.eta_item_code !== undefined ? { etaItemCode: dto.eta_item_code } : {}),
          ...(dto.available !== undefined ? { available: dto.available } : {}),
          ...(dto.sort_order !== undefined ? { sortOrder: dto.sort_order } : {}),
          ...(dto.archived !== undefined
            ? { archivedAt: dto.archived ? (before.archivedAt ?? new Date()) : null }
            : {}),
        },
      });
      if (dto.sizes !== undefined || dto.options !== undefined) {
        const current = await tx.menuItem.findFirstOrThrow({
          where: { id },
          include: ITEM_INCLUDE,
        });
        await this.replaceChoices(
          tx,
          ctx,
          id,
          dto.sizes ??
            current.sizes.map((s) => ({ name: s.name, price: money(s.price).toString() })),
          dto.options ??
            current.options.map((o) => ({
              kind: o.kind,
              name: o.name,
              price: money(o.price).toString(),
            })),
        );
      }
      const archivedNow = dto.archived === true && before.archivedAt === null;
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: archivedNow ? 'MENU_ITEM_ARCHIVED' : 'MENU_ITEM_UPDATED',
        entityType: 'menu_item',
        entityId: id,
        oldValues: {
          name: before.name,
          price: money(before.price).toString(),
          available: before.available,
        },
        newValues: {
          fields: Object.keys(dto).sort(),
          ...(dto.price !== undefined ? { price: dto.price } : {}),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.item(tx, id);
    });
  }

  // -------------------------------------------------------------------------
  // Recipes (phase R2)
  // -------------------------------------------------------------------------

  getRecipe(ctx: AuthContext, id: string): Promise<RecipePayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      return this.recipe(tx, id);
    });
  }

  /** Replaces the item's recipe as a whole: every size's lines and its own. */
  setRecipe(
    ctx: AuthContext,
    id: string,
    dto: RecipeDto,
    origin: RequestOrigin,
  ): Promise<RecipePayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const item = await tx.menuItem.findFirst({
        where: { id },
        select: { id: true, sizes: { select: { id: true } } },
      });
      if (!item) throw notFound();
      const sizeIds = new Set(item.sizes.map((s) => s.id));
      const seen = new Set<string>();
      const lines = dto.lines.map((line, index) => {
        const sizeId = line.size_id ?? null;
        if (sizeId !== null && !sizeIds.has(sizeId))
          throw fieldError({ [`lines.${String(index)}.size_id`]: ['invalid'] });
        const qty = parseQuantity(line.quantity);
        if (!qty) throw fieldError({ [`lines.${String(index)}.quantity`]: ['invalid'] });
        const key = `${sizeId ?? '-'}|${line.product_id}`;
        if (seen.has(key))
          throw fieldError({ [`lines.${String(index)}.product_id`]: ['already_taken'] });
        seen.add(key);
        return { sizeId, productId: line.product_id, quantity: qty };
      });
      const productIds = [...new Set(lines.map((l) => l.productId))];
      const products = await tx.product.findMany({
        where: { id: { in: productIds }, deletedAt: null },
        select: { id: true },
      });
      const found = new Set(products.map((p) => p.id));
      lines.forEach((line, index) => {
        if (!found.has(line.productId))
          throw fieldError({ [`lines.${String(index)}.product_id`]: ['not_found'] });
      });
      const before = await tx.menuRecipeLine.count({ where: { itemId: id } });
      await tx.menuRecipeLine.deleteMany({ where: { itemId: id } });
      if (lines.length > 0) {
        await tx.menuRecipeLine.createMany({
          data: lines.map((line, index) => ({
            id: generateId(),
            companyId: ctx.companyId,
            itemId: id,
            sizeId: line.sizeId,
            productId: line.productId,
            quantity: line.quantity.toString(),
            sortOrder: index,
          })),
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'MENU_ITEM_RECIPE_CHANGED',
        entityType: 'menu_item',
        entityId: id,
        oldValues: { lines: before },
        newValues: { lines: lines.length, products: productIds.length },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.recipe(tx, id);
    });
  }

  private async recipe(tx: TenantClient, id: string): Promise<RecipePayload> {
    const item = await tx.menuItem.findFirst({
      where: { id },
      include: { sizes: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] } },
    });
    if (!item) throw notFound();
    const rows = await tx.menuRecipeLine.findMany({
      where: { itemId: id },
      orderBy: { sortOrder: 'asc' },
      include: {
        product: { select: { id: true, nameAr: true, nameEn: true, sku: true, unit: true } },
      },
    });
    const recipe = (await recipesOf(tx, [id])).get(id) ?? [];
    const costs = await productCosts(
      tx,
      rows.map((r) => r.productId),
    );
    const zero = money('0');
    const rowsOut = rows.map((row) => {
      const unitCost = costs.get(row.productId) ?? zero;
      const line = recipeCost(
        [{ sizeId: row.sizeId, productId: row.productId, quantity: quantity(row.quantity) }],
        1,
        costs,
      );
      return {
        id: row.id,
        size_id: row.sizeId,
        product: {
          id: row.product.id,
          name_ar: row.product.nameAr,
          name_en: row.product.nameEn,
          sku: row.product.sku,
          unit: row.product.unit,
        },
        quantity: quantity(row.quantity).toString(),
        unit_cost: unitCost.toString(),
        cost: (line ?? zero).toString(),
      };
    });
    const sizes: { id: string | null; name: string | null; price: string }[] =
      item.sizes.length > 0
        ? item.sizes.map((s) => ({ id: s.id, name: s.name, price: money(s.price).toString() }))
        : [{ id: null, name: null, price: money(item.price).toString() }];
    return {
      item_id: id,
      lines: rowsOut,
      costs: sizes.map((size) => {
        const cost = recipeCost(recipeFor(recipe, size.id), 1, costs);
        return {
          size_id: size.id,
          size_name: size.name,
          price: size.price,
          cost: cost === null ? null : cost.toString(),
          margin_percent: marginPercent(money(size.price), cost),
        };
      }),
    };
  }

  private async category(tx: TenantClient, id: string): Promise<void> {
    const row = await tx.menuCategory.findFirst({ where: { id }, select: { id: true } });
    if (!row) throw fieldError({ category_id: ['not_found'] });
  }

  /** Sizes and options are replaced as a whole; order lines keep their own copies. */
  private async replaceChoices(
    tx: TenantClient,
    ctx: AuthContext,
    itemId: string,
    sizes: readonly SizeDto[],
    options: readonly OptionDto[],
  ): Promise<void> {
    const sizeNames = sizes.map((s) => s.name.toLocaleLowerCase());
    if (new Set(sizeNames).size !== sizeNames.length)
      throw fieldError({ sizes: ['already_taken'] });
    // A size keeps its id while its name stays (case aside), so the POS's
    // open screens and the size's own recipe (phase R2) still point at it.
    // A removed or renamed size is deleted, and its recipe lines with it.
    const existing = await tx.menuItemSize.findMany({ where: { itemId } });
    const byName = new Map(existing.map((row) => [row.name.toLocaleLowerCase(), row]));
    const kept = new Set<string>();
    for (const [index, size] of sizes.entries()) {
      const match = byName.get(size.name.toLocaleLowerCase());
      if (match) {
        kept.add(match.id);
        await tx.menuItemSize.update({
          where: { id: match.id },
          data: { name: size.name, price: size.price, sortOrder: index },
        });
      } else {
        await tx.menuItemSize.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            itemId,
            name: size.name,
            price: size.price,
            sortOrder: index,
          },
        });
      }
    }
    const removed = existing.filter((row) => !kept.has(row.id)).map((row) => row.id);
    if (removed.length > 0) await tx.menuItemSize.deleteMany({ where: { id: { in: removed } } });
    await tx.menuItemOption.deleteMany({ where: { itemId } });
    if (options.length > 0) {
      await tx.menuItemOption.createMany({
        data: options.map((o, index) => ({
          id: generateId(),
          companyId: ctx.companyId,
          itemId,
          kind: o.kind,
          name: o.name,
          price: o.price,
          sortOrder: index,
        })),
      });
    }
  }

  private async item(tx: TenantClient, id: string): Promise<MenuItemPayload> {
    const row = await tx.menuItem.findFirst({ where: { id }, include: ITEM_INCLUDE });
    if (!row) throw notFound();
    return itemPayload(row, true);
  }

  // -------------------------------------------------------------------------
  // Photos
  // -------------------------------------------------------------------------

  async uploadImage(
    ctx: AuthContext,
    id: string,
    file: UploadedPart | undefined,
    origin: RequestOrigin,
  ): Promise<MenuItemPayload> {
    if (!file) throw fieldError({ image: ['required'] });
    if (file.buffer.length > MAX_MENU_IMAGE_BYTES) throw fieldError({ image: ['too_large'] });
    const inspected = inspectLogo(file.buffer);
    if (typeof inspected === 'string')
      throw fieldError({ image: [inspected === 'too_large' ? 'too_large' : 'unsupported_type'] });
    if (inspected.type === 'svg') throw fieldError({ image: ['unsupported_type'] });
    // Permission and existence first, before anything is written to storage.
    await this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const row = await tx.menuItem.findFirst({ where: { id }, select: { id: true } });
      if (!row) throw notFound();
    });
    const key = `companies/${ctx.companyId}/menu/${generateId()}.${inspected.type === 'jpeg' ? 'jpg' : 'png'}`;
    const contentType = inspected.type === 'jpeg' ? 'image/jpeg' : 'image/png';
    await this.storage.put({ key, body: file.buffer, contentType, checksum: sha256(file.buffer) });
    let replaced: string | null = null;
    try {
      const result = await this.tenant(ctx, async (tx) => {
        const before = await tx.menuItem.findFirst({ where: { id }, select: { imageKey: true } });
        if (!before) throw notFound();
        replaced = before.imageKey;
        await tx.menuItem.update({
          where: { id },
          data: { imageKey: key, imageType: inspected.type, imageVersion: { increment: 1 } },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'MENU_ITEM_IMAGE_CHANGED',
          entityType: 'menu_item',
          entityId: id,
          newValues: { type: inspected.type, width: inspected.width, height: inspected.height },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.item(tx, id);
      });
      await this.discard(replaced);
      return result;
    } catch (error) {
      await this.discard(key);
      throw error;
    }
  }

  async removeImage(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<MenuItemPayload> {
    let replaced: string | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const before = await tx.menuItem.findFirst({ where: { id }, select: { imageKey: true } });
      if (!before) throw notFound();
      if (before.imageKey) {
        replaced = before.imageKey;
        await tx.menuItem.update({
          where: { id },
          data: { imageKey: null, imageType: null, imageVersion: { increment: 1 } },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'MENU_ITEM_IMAGE_CHANGED',
          entityType: 'menu_item',
          entityId: id,
          newValues: { removed: true },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      }
      return this.item(tx, id);
    });
    await this.discard(replaced);
    return result;
  }

  async image(ctx: AuthContext, id: string): Promise<ImageStream> {
    const row = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      // Anyone who sees the menu or an order line may see its photo.
      if (
        !can(access, 'menu.view') &&
        !can(access, 'kitchen.view') &&
        !can(access, 'waiter.view')
      ) {
        requireAction(access, 'menu.view');
      }
      return tx.menuItem.findFirst({ where: { id }, select: { imageKey: true, imageType: true } });
    });
    if (!row?.imageKey) throw notFound();
    // The key always sits under this company's own prefix; anything else is refused.
    if (!row.imageKey.startsWith(`companies/${ctx.companyId}/menu/`)) throw notFound();
    return {
      stream: await this.storage.get(row.imageKey),
      contentType: row.imageType === 'jpeg' ? 'image/jpeg' : 'image/png',
    };
  }

  /** Best effort: an orphaned object costs storage, never correctness. */
  private async discard(key: string | null): Promise<void> {
    if (!key) return;
    try {
      await this.storage.delete(key);
    } catch {
      // Left for a later clean-up.
    }
  }
}
