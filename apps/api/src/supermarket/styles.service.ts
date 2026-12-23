/**
 * 1to1OS Business — clothing stores: one product in sizes and colours.
 *
 * The owner turns a product into a style ("Linen shirt") and gives it sizes
 * and colours. Each size and colour is an ordinary product — its own SKU,
 * barcode, price and stock — so the till, buying, counts, returns and
 * receipts need nothing new. The style itself is never sold and holds no
 * stock (the ledger refuses it).
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import type { FieldIssue } from '../company-structure/tenant-scoped.service.js';
import {
  fieldError,
  isUniqueViolation,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import { requireOwner, resolveSupermarket } from './supermarket-access.js';
import type { StyleGridDto, UpdateVariantDto } from './supermarket.dto.js';
import { money, quantity as qty } from './supermarket-rules.js';
import {
  cleanLabels,
  gridOf,
  STYLE_MAX_VARIANTS,
  storeBarcode,
  variantKey,
  variantName,
  variantSku,
} from './style-rules.js';

export interface StyleVariantPayload {
  readonly id: string;
  readonly size: string | null;
  readonly colour: string | null;
  readonly sku: string;
  readonly barcode: string | null;
  readonly price: string;
  readonly cost: string;
  readonly active: boolean;
  /** On hand across the company's warehouses. */
  readonly stock: string;
}

export interface StylePayload {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly price: string;
  readonly is_style: boolean;
  readonly sizes: readonly string[];
  readonly colours: readonly string[];
  readonly variants: readonly StyleVariantPayload[];
}

@Injectable()
export class StylesService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  private async payload(tx: TenantClient, id: string): Promise<StylePayload> {
    const row = await tx.product.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        sku: true,
        sellingPrice: true,
        isStyle: true,
        styleSizes: true,
        styleColours: true,
        variants: {
          where: { deletedAt: null },
          select: {
            id: true,
            size: true,
            colour: true,
            sku: true,
            sellingPrice: true,
            costPrice: true,
            status: true,
            barcodes: { select: { code: true }, orderBy: { createdAt: 'asc' }, take: 1 },
            stock: { select: { quantity: true } },
          },
        },
      },
    });
    if (!row) throw notFound();
    // In the owner's order: sizes first, then colours.
    const sizeAt = (s: string | null): number => (s ? row.styleSizes.indexOf(s) : -1);
    const colourAt = (c: string | null): number => (c ? row.styleColours.indexOf(c) : -1);
    const variants = [...row.variants].sort(
      (a, b) =>
        Number(b.status === 'active') - Number(a.status === 'active') ||
        sizeAt(a.size) - sizeAt(b.size) ||
        colourAt(a.colour) - colourAt(b.colour) ||
        a.sku.localeCompare(b.sku),
    );
    return {
      id: row.id,
      name_ar: row.nameAr,
      name_en: row.nameEn,
      sku: row.sku,
      price: money(row.sellingPrice).toString(),
      is_style: row.isStyle,
      sizes: row.styleSizes,
      colours: row.styleColours,
      variants: variants.map((v) => ({
        id: v.id,
        size: v.size,
        colour: v.colour,
        sku: v.sku,
        barcode: v.barcodes[0]?.code ?? null,
        price: money(v.sellingPrice).toString(),
        cost: money(v.costPrice).toString(),
        active: v.status === 'active',
        stock: Decimal.sum(
          v.stock.map((s) => qty(s.quantity)),
          3,
        ).toString(),
      })),
    };
  }

  get(ctx: AuthContext, id: string): Promise<StylePayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveSupermarket(tx, ctx));
      return this.payload(tx, id);
    });
  }

  /** A barcode for the store's own label that no product has yet. */
  private async freshBarcode(tx: TenantClient, prefix: string): Promise<string> {
    for (let i = 0; i < 20; i += 1) {
      const code = storeBarcode(prefix);
      const taken = await tx.productBarcode.findFirst({ where: { code }, select: { id: true } });
      if (!taken) return code;
    }
    throw new AppException(ERROR_CODES.CONFLICT, 409);
  }

  /** A SKU no product of the company has, from the variant's labels. */
  private async freshSku(tx: TenantClient, base: string): Promise<string> {
    for (let n = 1; n < 100; n += 1) {
      const sku = n === 1 ? base : `${base.slice(0, 46)}-${String(n)}`;
      const taken = await tx.product.findFirst({ where: { sku }, select: { id: true } });
      if (!taken) return sku;
    }
    throw new AppException(ERROR_CODES.CONFLICT, 409);
  }

  /**
   * Sets the sizes and colours of a style (turning a product into one the
   * first time). New pairs become new variants at the style's price, each
   * with its own SKU and barcode; pairs taken off are kept but discontinued.
   */
  async saveGrid(
    ctx: AuthContext,
    id: string,
    dto: StyleGridDto,
    origin: RequestOrigin,
  ): Promise<StylePayload> {
    const sizes = cleanLabels(dto.sizes);
    const colours = cleanLabels(dto.colours);
    const problems: Record<string, FieldIssue[]> = {};
    if (typeof sizes === 'string') problems.sizes = [sizes];
    if (typeof colours === 'string') problems.colours = [colours];
    if (Object.keys(problems).length) throw fieldError(problems);
    const s = sizes as string[];
    const c = colours as string[];
    if (s.length === 0 && c.length === 0) throw fieldError({ sizes: ['required'] });
    const grid = gridOf(s, c);
    if (grid.length > STYLE_MAX_VARIANTS) throw fieldError({ sizes: ['too_many'] });
    try {
      return await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveSupermarket(tx, ctx));
        await tx.$executeRaw`SELECT 1 FROM products WHERE id = ${id}::uuid FOR UPDATE`;
        const style = await tx.product.findFirst({
          where: { id, deletedAt: null },
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            sku: true,
            unit: true,
            categoryId: true,
            supplierId: true,
            costPrice: true,
            sellingPrice: true,
            etaItemCode: true,
            isStyle: true,
            styleId: true,
            soldByWeight: true,
            styleSizes: true,
            styleColours: true,
            barcodes: { select: { id: true } },
            stock: { select: { quantity: true } },
            variants: { select: { id: true, size: true, colour: true, status: true } },
          },
        });
        if (!style) throw notFound();
        // A size of a style is not a style itself.
        if (style.styleId) throw fieldError({ product: ['is_variant'] });
        if (!style.isStyle) {
          // Its stock and barcodes would belong to no size: move them first.
          if (style.soldByWeight) throw fieldError({ product: ['weighed'] });
          if (style.stock.some((row) => !qty(row.quantity).isZero()))
            throw fieldError({ product: ['has_stock'] });
          if (style.barcodes.length) throw fieldError({ product: ['has_barcodes'] });
        }
        const settings = await tx.supermarketSettings.findUnique({
          where: { companyId: ctx.companyId },
          select: { scalePrefix: true },
        });
        const prefix = settings?.scalePrefix ?? '21';
        const existing = new Map(style.variants.map((v) => [variantKey(v.size, v.colour), v]));
        const wanted = new Set(grid.map((g) => variantKey(g.size, g.colour)));
        let added = 0;
        let back = 0;
        for (const pair of grid) {
          const names = {
            nameAr: variantName(style.nameAr, pair.size, pair.colour),
            nameEn: variantName(style.nameEn, pair.size, pair.colour),
          };
          const found = existing.get(variantKey(pair.size, pair.colour));
          if (found) {
            if (found.status !== 'active') back += 1;
            await tx.product.update({
              where: { id: found.id },
              data: { ...names, size: pair.size, colour: pair.colour, status: 'active' },
            });
            continue;
          }
          const variantId = generateId();
          await tx.product.create({
            data: {
              id: variantId,
              companyId: ctx.companyId,
              ...names,
              sku: await this.freshSku(tx, variantSku(style.sku, pair.size, pair.colour)),
              unit: style.unit,
              categoryId: style.categoryId,
              supplierId: style.supplierId,
              costPrice: style.costPrice,
              sellingPrice: style.sellingPrice,
              etaItemCode: style.etaItemCode,
              styleId: style.id,
              size: pair.size,
              colour: pair.colour,
            },
          });
          await tx.productBarcode.create({
            data: {
              id: generateId(),
              companyId: ctx.companyId,
              productId: variantId,
              code: await this.freshBarcode(tx, prefix),
              packQuantity: '1',
            },
          });
          added += 1;
        }
        const off = style.variants.filter(
          (v) => v.status === 'active' && !wanted.has(variantKey(v.size, v.colour)),
        );
        if (off.length)
          await tx.product.updateMany({
            where: { id: { in: off.map((v) => v.id) } },
            data: { status: 'discontinued' },
          });
        await tx.product.update({
          where: { id },
          data: { isStyle: true, styleSizes: s, styleColours: c },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'SUPERMARKET_STYLE_CHANGED',
          entityType: 'product',
          entityId: id,
          oldValues: {
            is_style: style.isStyle,
            sizes: style.styleSizes,
            colours: style.styleColours,
          },
          newValues: {
            is_style: true,
            sizes: s,
            colours: c,
            added,
            back,
            taken_off: off.length,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.payload(tx, id);
      });
    } catch (error) {
      // Two owners saving the same grid at once.
      if (isUniqueViolation(error)) throw fieldError({ sizes: ['duplicate'] });
      throw error;
    }
  }

  /** One size and colour: its price, its barcode, on or off. */
  async updateVariant(
    ctx: AuthContext,
    styleId: string,
    variantId: string,
    dto: UpdateVariantDto,
    origin: RequestOrigin,
  ): Promise<StylePayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        requireOwner(await resolveSupermarket(tx, ctx));
        const variant = await tx.product.findFirst({
          where: { id: variantId, styleId, deletedAt: null },
          select: {
            id: true,
            sellingPrice: true,
            costPrice: true,
            status: true,
            barcodes: { select: { code: true } },
          },
        });
        if (!variant) throw notFound();
        const price = dto.selling_price === undefined ? null : money(dto.selling_price);
        const cost = dto.cost_price === undefined ? null : money(dto.cost_price);
        if (price?.isNegative()) throw fieldError({ selling_price: ['invalid'] });
        if (cost?.isNegative()) throw fieldError({ cost_price: ['invalid'] });
        if (dto.barcode !== undefined) {
          if (dto.barcode !== null) {
            // One code is one product: name the product that already has it.
            const clash = await tx.productBarcode.findFirst({
              where: { code: dto.barcode, productId: { not: variantId } },
              select: { product: { select: { nameAr: true, nameEn: true } } },
            });
            if (clash)
              throw new AppException(ERROR_CODES.VALIDATION_FAILED, 422, {
                fields: {
                  barcode: ['already_taken'],
                  product_name_ar: [clash.product.nameAr],
                  product_name_en: [clash.product.nameEn],
                },
              });
          }
          await tx.productBarcode.deleteMany({ where: { productId: variantId } });
          if (dto.barcode !== null)
            await tx.productBarcode.create({
              data: {
                id: generateId(),
                companyId: ctx.companyId,
                productId: variantId,
                code: dto.barcode,
                packQuantity: '1',
              },
            });
        }
        await tx.product.update({
          where: { id: variantId },
          data: {
            ...(price ? { sellingPrice: price.toString() } : {}),
            ...(cost ? { costPrice: cost.toString() } : {}),
            ...(dto.active !== undefined ? { status: dto.active ? 'active' : 'discontinued' } : {}),
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'SUPERMARKET_STYLE_CHANGED',
          entityType: 'product',
          entityId: variantId,
          oldValues: {
            selling_price: money(variant.sellingPrice).toString(),
            cost_price: money(variant.costPrice).toString(),
            active: variant.status === 'active',
            barcodes: variant.barcodes.map((b) => b.code),
          },
          newValues: {
            ...(price ? { selling_price: price.toString() } : {}),
            ...(cost ? { cost_price: cost.toString() } : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
            ...(dto.barcode !== undefined ? { barcodes: dto.barcode ? [dto.barcode] : [] } : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.payload(tx, styleId);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ barcode: ['already_taken'] });
      throw error;
    }
  }
}
