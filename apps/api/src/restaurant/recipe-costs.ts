/**
 * Phase R2 — reading what recipes need from the database: an item's recipe
 * lines, and what each product costs now.
 *
 * Cost is the product's average cost: at one warehouse when a branch draws
 * from one, else across every location (recipe-rules.ts `averageCost`). A
 * product with no stock anywhere falls back to its cost price.
 */

import type { TenantClient } from '@ufuq/db';
import type { Decimal } from '@ufuq/money';

import { money, quantity } from '../warehouse/warehouse-rules.js';

import { averageCost } from './recipe-rules.js';
import type { RecipeLine } from './recipe-rules.js';

/** Every recipe line of these items, grouped by item. */
export async function recipesOf(
  tx: TenantClient,
  itemIds: readonly string[],
): Promise<Map<string, RecipeLine[]>> {
  const out = new Map<string, RecipeLine[]>();
  if (itemIds.length === 0) return out;
  const rows = await tx.menuRecipeLine.findMany({
    where: { itemId: { in: [...new Set(itemIds)] } },
    orderBy: { sortOrder: 'asc' },
    select: { itemId: true, sizeId: true, productId: true, quantity: true },
  });
  for (const row of rows) {
    const list = out.get(row.itemId) ?? [];
    list.push({ sizeId: row.sizeId, productId: row.productId, quantity: quantity(row.quantity) });
    out.set(row.itemId, list);
  }
  return out;
}

/** The current unit cost of each product, company-wide or at one warehouse. */
export async function productCosts(
  tx: TenantClient,
  productIds: readonly string[],
  warehouseId: string | null = null,
): Promise<Map<string, Decimal>> {
  const ids = [...new Set(productIds)];
  const out = new Map<string, Decimal>();
  if (ids.length === 0) return out;
  const products = await tx.product.findMany({
    where: { id: { in: ids } },
    select: { id: true, costPrice: true },
  });
  const balances = await tx.productStock.findMany({
    where: { productId: { in: ids }, ...(warehouseId ? { warehouseId } : {}) },
    select: { productId: true, quantity: true, averageCost: true },
  });
  for (const product of products) {
    out.set(
      product.id,
      averageCost(
        balances
          .filter((b) => b.productId === product.id)
          .map((b) => ({ quantity: quantity(b.quantity), averageCost: money(b.averageCost) })),
        money(product.costPrice),
      ),
    );
  }
  return out;
}
