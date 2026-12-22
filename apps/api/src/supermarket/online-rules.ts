/**
 * Supermarket phase 4: online orders. The rules, free of the database.
 *
 * An order moves through six statuses — placed, picking, ready,
 * out_for_delivery, delivered, settled — or is cancelled before it is
 * delivered. A rider who could not deliver brings it back (out → ready).
 *
 * Each line is picked (perhaps less, or a weighed amount), swapped for
 * another product after calling the customer, or missing. The order's total
 * follows what was packed; the delivery fee is added once anything is.
 */
import { randomBytes } from 'node:crypto';

import { Decimal } from '@ufuq/money';

import { lineTotal } from './supermarket-rules.js';

export const ONLINE_STATUSES = [
  'placed',
  'picking',
  'ready',
  'out_for_delivery',
  'delivered',
  'settled',
  'cancelled',
] as const;
export type OnlineStatus = (typeof ONLINE_STATUSES)[number];

export const PAY_KINDS = ['cash', 'card'] as const;
export type PayKind = (typeof PAY_KINDS)[number];

const MOVES: Readonly<Record<OnlineStatus, readonly OnlineStatus[]>> = {
  placed: ['picking', 'cancelled'],
  picking: ['ready', 'cancelled'],
  ready: ['out_for_delivery', 'picking', 'cancelled'],
  // Not delivered (nobody home, refused at the door): back to the branch, or cancelled.
  out_for_delivery: ['delivered', 'ready', 'cancelled'],
  delivered: ['settled'],
  settled: [],
  cancelled: [],
};

export function canMove(from: string, to: OnlineStatus): boolean {
  return (MOVES[from as OnlineStatus] ?? []).includes(to);
}

/** Orders still being worked on, for the branch's board. */
export const ACTIVE_STATUSES: readonly OnlineStatus[] = [
  'placed',
  'picking',
  'ready',
  'out_for_delivery',
  'delivered',
];

export type LineState = 'waiting' | 'picked' | 'swapped' | 'missing';

export interface PickLine {
  readonly state: LineState;
  readonly quantity: Decimal;
  readonly unitPrice: Decimal;
  readonly pickedQuantity: Decimal | null;
  readonly swapUnitPrice: Decimal | null;
}

/** What a line charges: as ordered until picked; then what was packed. */
export function lineCharge(line: PickLine): Decimal {
  switch (line.state) {
    case 'missing':
      return Decimal.zero(2);
    case 'picked':
      return lineTotal(line.pickedQuantity ?? line.quantity, line.unitPrice);
    case 'swapped':
      return lineTotal(line.pickedQuantity ?? line.quantity, line.swapUnitPrice ?? line.unitPrice);
    default:
      return lineTotal(line.quantity, line.unitPrice);
  }
}

export interface OnlineTotals {
  readonly subtotal: Decimal;
  readonly deliveryFee: Decimal;
  readonly total: Decimal;
}

/** The order's totals; an order with nothing in it pays no delivery fee. */
export function onlineTotals(lines: readonly PickLine[], fee: Decimal): OnlineTotals {
  const subtotal = Decimal.sum(lines.map(lineCharge), 2);
  const deliveryFee = subtotal.isPositive() ? fee : Decimal.zero(2);
  return { subtotal, deliveryFee, total: subtotal.add(deliveryFee) };
}

/** Every line decided (picked, swapped or missing), and something to deliver. */
export function readyProblem(lines: readonly PickLine[]): 'not_picked' | 'empty' | null {
  if (lines.some((l) => l.state === 'waiting')) return 'not_picked';
  if (!lines.some((l) => l.state !== 'missing')) return 'empty';
  return null;
}

export interface DeliveredOrder {
  readonly total: Decimal;
  readonly paidBy: PayKind;
}

/** What a rider should hand in: the cash orders' totals; the card ones are already in the bank. */
export function settlementOf(orders: readonly DeliveredOrder[]): {
  readonly expectedCash: Decimal;
  readonly cardTotal: Decimal;
} {
  return {
    expectedCash: Decimal.sum(
      orders.filter((o) => o.paidBy === 'cash').map((o) => o.total),
      2,
    ),
    cardTotal: Decimal.sum(
      orders.filter((o) => o.paidBy === 'card').map((o) => o.total),
      2,
    ),
  };
}

/** A short public link: 10 letters and digits that are easy to read aloud. */
export function newShopSlug(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(10);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

export const SLUG_PATTERN = /^[a-z0-9]{6,40}$/;
