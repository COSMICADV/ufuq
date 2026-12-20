/**
 * Store prices as the till and the shelf see them (phase 2b): a product's
 * own price, replaced by a price for all branches, by a branch's own price,
 * or by a markdown for a lot near its expiry — see `effectivePrice`.
 */
import type { TenantClient } from '@ufuq/db';
import type { Decimal } from '@ufuq/money';

import { effectivePrice } from './fresh-rules.js';
import type { EffectivePrice, StorePriceRow } from './fresh-rules.js';
import { money, quantity } from './supermarket-rules.js';

/**
 * Every price that is not cancelled and has not ended by `from`, for these
 * products (or all), at this branch or all branches. A markdown whose lot has
 * sold out is marked spent.
 */
export async function loadStorePrices(
  tx: TenantClient,
  branchId: string | null,
  productIds: readonly string[] | null,
  from: Date,
): Promise<StorePriceRow[]> {
  const rows = await tx.storePrice.findMany({
    where: {
      cancelledAt: null,
      OR: [{ endsAt: null }, { endsAt: { gt: from } }],
      ...(productIds ? { productId: { in: [...productIds] } } : {}),
      ...(branchId ? { branchId: { in: [branchId] } } : {}),
    },
    select: {
      id: true,
      productId: true,
      branchId: true,
      kind: true,
      price: true,
      startsAt: true,
      endsAt: true,
      lot: { select: { remaining: true } },
    },
  });
  // Prices for all branches have no branch, so they are fetched apart.
  const everywhere = branchId
    ? await tx.storePrice.findMany({
        where: {
          cancelledAt: null,
          branchId: null,
          OR: [{ endsAt: null }, { endsAt: { gt: from } }],
          ...(productIds ? { productId: { in: [...productIds] } } : {}),
        },
        select: {
          id: true,
          productId: true,
          branchId: true,
          kind: true,
          price: true,
          startsAt: true,
          endsAt: true,
          lot: { select: { remaining: true } },
        },
      })
    : [];
  return [...rows, ...everywhere].map((r) => ({
    id: r.id,
    productId: r.productId,
    branchId: r.branchId,
    kind: r.kind === 'markdown' ? 'markdown' : 'price',
    price: money(r.price),
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    spent: r.lot !== null && !quantity(r.lot.remaining).isPositive(),
  }));
}

/** Each product's price at this branch at this moment. */
export function pricesAt(
  products: readonly { id: string; base: Decimal }[],
  rows: readonly StorePriceRow[],
  branchId: string,
  at: Date,
): Map<string, EffectivePrice> {
  const byProduct = new Map<string, StorePriceRow[]>();
  for (const row of rows) {
    const list = byProduct.get(row.productId) ?? [];
    list.push(row);
    byProduct.set(row.productId, list);
  }
  return new Map(
    products.map((p) => [p.id, effectivePrice(p.base, byProduct.get(p.id) ?? [], branchId, at)]),
  );
}
