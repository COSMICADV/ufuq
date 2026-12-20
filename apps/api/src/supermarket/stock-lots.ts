/**
 * Stock lots: the dated part of a warehouse's stock (phase 2b).
 *
 * The stock ledger stays the one record of how much of a product a
 * warehouse holds. Lots say which expiry dates part of that stock carries:
 * a delivery received with an expiry date adds a lot; a sale takes from the
 * lots after the stock in no lot (first expiry, first out); a void or a
 * return puts back into the lots the sale took from; a write-off takes from
 * one lot. Every change is a lot move, and a lot's remaining quantity moves
 * only under its row lock, taken after the ledger's own locks.
 */
import { generateId } from '@ufuq/db';
import type { TenantClient } from '@ufuq/db';
import type { Decimal } from '@ufuq/money';

import { putBackToLots, takeFromLots } from './fresh-rules.js';
import type { LotTake } from './fresh-rules.js';
import { quantity } from './supermarket-rules.js';

export type LotMoveKind = 'received' | 'sold' | 'voided' | 'returned' | 'written_off';

interface LockedLot {
  readonly id: string;
  readonly expiryDate: string;
  readonly remaining: Decimal;
}

/** Lock a product's open lots in one warehouse, in id order. */
async function lockLots(
  tx: TenantClient,
  productId: string,
  warehouseId: string,
  ids?: readonly string[],
): Promise<LockedLot[]> {
  const rows = ids
    ? await tx.$queryRaw<{ id: string; expiry_date: Date; remaining: { toString(): string } }[]>`
        SELECT id, expiry_date, remaining FROM stock_lots
        WHERE id = ANY(${[...ids]}::uuid[]) ORDER BY id FOR UPDATE`
    : await tx.$queryRaw<{ id: string; expiry_date: Date; remaining: { toString(): string } }[]>`
        SELECT id, expiry_date, remaining FROM stock_lots
        WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid AND remaining > 0
        ORDER BY id FOR UPDATE`;
  return rows.map((r) => ({
    id: r.id,
    expiryDate: r.expiry_date.toISOString().slice(0, 10),
    remaining: quantity(r.remaining),
  }));
}

async function move(
  tx: TenantClient,
  companyId: string,
  userId: string,
  lot: LockedLot,
  kind: LotMoveKind,
  signed: Decimal,
  saleId: string | null,
  reason: string | null = null,
): Promise<void> {
  await tx.stockLot.update({
    where: { id: lot.id },
    data: { remaining: lot.remaining.add(signed).toString() },
  });
  await tx.stockLotMove.create({
    data: {
      id: generateId(),
      companyId,
      lotId: lot.id,
      kind,
      quantity: signed.toString(),
      saleId,
      reason,
      createdBy: userId,
    },
  });
}

/** A delivery's accepted quantity, with its expiry date, becomes a lot. */
export async function addLot(
  tx: TenantClient,
  companyId: string,
  userId: string,
  input: {
    productId: string;
    warehouseId: string;
    lotCode: string | null;
    expiryDate: Date;
    quantity: Decimal;
    unitCost: Decimal;
    receiptLineId: string | null;
  },
): Promise<string> {
  const id = generateId();
  await tx.stockLot.create({
    data: {
      id,
      companyId,
      productId: input.productId,
      warehouseId: input.warehouseId,
      lotCode: input.lotCode,
      expiryDate: input.expiryDate,
      received: input.quantity.toString(),
      remaining: input.quantity.toString(),
      unitCost: input.unitCost.toString(),
      receiptLineId: input.receiptLineId,
      createdBy: userId,
    },
  });
  await tx.stockLotMove.create({
    data: {
      id: generateId(),
      companyId,
      lotId: id,
      kind: 'received',
      quantity: input.quantity.toString(),
      createdBy: userId,
    },
  });
  return id;
}

/**
 * A sale of `amount` of a product: take it from the lots after the stock in
 * no lot. `onHand` is the warehouse's balance before the sale, read under the
 * ledger's lock.
 */
export async function takeForSale(
  tx: TenantClient,
  companyId: string,
  userId: string,
  saleId: string,
  productId: string,
  warehouseId: string,
  amount: Decimal,
  onHand: Decimal,
): Promise<LotTake[]> {
  const lots = await lockLots(tx, productId, warehouseId);
  if (lots.length === 0) return [];
  const takes = takeFromLots(onHand, lots, amount);
  const byId = new Map(lots.map((l) => [l.id, l]));
  for (const t of takes) {
    const lot = byId.get(t.lotId);
    if (lot) await move(tx, companyId, userId, lot, 'sold', t.quantity.negate(), saleId);
  }
  return takes;
}

/**
 * Stock coming back from a sale: into the lots the sale took it from, the
 * latest expiry first. `amount` null puts back everything the sale still
 * holds (a void). What the sale did not take from lots comes back to no lot.
 */
export async function putBackForSale(
  tx: TenantClient,
  companyId: string,
  userId: string,
  saleId: string,
  productId: string,
  warehouseId: string,
  amount: Decimal | null,
  kind: 'voided' | 'returned',
): Promise<void> {
  const moves = await tx.stockLotMove.findMany({
    where: { saleId, lot: { productId, warehouseId } },
    select: { lotId: true, quantity: true, lot: { select: { expiryDate: true } } },
  });
  if (moves.length === 0) return;
  const held = new Map<string, { expiryDate: string; held: Decimal }>();
  for (const m of moves) {
    const entry = held.get(m.lotId) ?? {
      expiryDate: m.lot.expiryDate.toISOString().slice(0, 10),
      held: quantity('0'),
    };
    // A sold move is negative; what came back already is positive.
    held.set(m.lotId, { ...entry, held: entry.held.subtract(quantity(m.quantity)) });
  }
  const taken = [...held.entries()].map(([lotId, h]) => ({ lotId, ...h }));
  const total = taken.reduce((sum, t) => sum.add(t.held), quantity('0'));
  const back = putBackToLots(taken, amount ?? total);
  if (back.length === 0) return;
  const locked = await lockLots(
    tx,
    productId,
    warehouseId,
    back.map((b) => b.lotId),
  );
  const byId = new Map(locked.map((l) => [l.id, l]));
  for (const b of back) {
    const lot = byId.get(b.lotId);
    if (lot) await move(tx, companyId, userId, lot, kind, b.quantity, saleId);
  }
}

/** Take a quantity out of one lot (a write-off). The caller checked it is there. */
export async function takeFromLot(
  tx: TenantClient,
  companyId: string,
  userId: string,
  lotId: string,
  amount: Decimal,
  reason: string,
): Promise<{ taken: boolean; remaining: Decimal } | null> {
  const [lot] = await lockLots(tx, '', '', [lotId]);
  if (!lot) return null;
  if (lot.remaining.compare(amount) < 0) return { taken: false, remaining: lot.remaining };
  await move(tx, companyId, userId, lot, 'written_off', amount.negate(), null, reason);
  return { taken: true, remaining: lot.remaining.subtract(amount) };
}
