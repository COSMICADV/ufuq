/**
 * Supermarket, phase 2b: the rules of fresh food, with no database in them.
 *
 * - Scale labels: an EAN-13 of the company's two-digit prefix, the product's
 *   five-digit scale code, the price in piastres and a check digit. The till
 *   charges the label's price and works out the weight from the product's
 *   price per kilo.
 * - Lots: a sale takes stock in no lot first (it is the oldest), then the
 *   lots by expiry date; a void or a return puts stock back into the lots it
 *   came from, the latest expiry first.
 * - Prices: a markdown comes first, then a branch's own price, then a price
 *   for every branch, then the product's own price; among prices of one
 *   kind the one that started last wins.
 */
import { Decimal } from '@ufuq/money';

import { lineTotal, MONEY_SCALE, QUANTITY_SCALE, quantity } from './supermarket-rules.js';

export const SCALE_PREFIX_PATTERN = /^2[0-9]$/;
export const SCALE_CODE_PATTERN = /^[0-9]{5}$/;
export const EXPIRY_WARNING_DAYS_MAX = 60;
export const MARKDOWN_PERCENTS = [10, 20, 25, 30, 40, 50, 70] as const;

// ---------------------------------------------------------------------------
// Scale labels
// ---------------------------------------------------------------------------

/** The EAN-13 check digit of twelve digits. */
export function ean13CheckDigit(twelve: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

export interface ScaleLabel {
  readonly scaleCode: string;
  /** In pounds, two decimals. */
  readonly price: Decimal;
}

/** A scale label's code and price, or null for any other barcode. */
export function parseScaleLabel(code: string, prefix: string): ScaleLabel | null {
  if (!/^[0-9]{13}$/.test(code) || !code.startsWith(prefix)) return null;
  if (ean13CheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const piastres = code.slice(7, 12);
  return {
    scaleCode: code.slice(2, 7),
    price: Decimal.parse(`${piastres.slice(0, 3)}.${piastres.slice(3)}`, MONEY_SCALE).rescale(
      MONEY_SCALE,
    ),
  };
}

/** The label a scale would print: for tests and for printing one by hand. */
export function scaleLabelCode(prefix: string, scaleCode: string, price: Decimal): string {
  const piastres = price.rescale(MONEY_SCALE).toString().replace('.', '').padStart(5, '0');
  if (piastres.length > 5) throw new RangeError('A scale label holds at most 999.99.');
  const twelve = `${prefix}${scaleCode}${piastres}`;
  return `${twelve}${String(ean13CheckDigit(twelve))}`;
}

export interface LabelWeight {
  /** In kilos, three decimals. */
  readonly quantity: Decimal;
  /** True when that weight at the product's price comes to the label's price exactly. */
  readonly matches: boolean;
}

/**
 * The weight behind a label's price at this price per kilo. A scale rounds
 * weight × price to the piastre, so a label printed at the same price has a
 * weight that gives its price back exactly; a label printed at another price
 * (the scale was not updated) does not, and the till treats it as a price
 * change.
 */
export function labelWeight(labelPrice: Decimal, pricePerKilo: Decimal): LabelWeight | null {
  if (!pricePerKilo.isPositive() || !labelPrice.isPositive()) return null;
  const guess = labelPrice
    .rescale(8)
    .divide(pricePerKilo.rescale(MONEY_SCALE), 'nearest')
    .rescale(QUANTITY_SCALE, 'nearest');
  const step = Decimal.parse('0.001', QUANTITY_SCALE);
  for (const candidate of [guess, guess.subtract(step), guess.add(step)]) {
    if (candidate.isPositive() && lineTotal(candidate, pricePerKilo).equals(labelPrice))
      return { quantity: candidate, matches: true };
  }
  if (!guess.isPositive()) return null;
  return { quantity: guess, matches: false };
}

// ---------------------------------------------------------------------------
// Lots
// ---------------------------------------------------------------------------

export interface LotStock {
  readonly id: string;
  readonly expiryDate: string;
  readonly remaining: Decimal;
}

export interface LotTake {
  readonly lotId: string;
  readonly quantity: Decimal;
}

/**
 * Which lots a sale of `amount` takes from. `onHand` is the warehouse's
 * balance before the sale; what it holds beyond the lots is in no lot and
 * goes first. Lots are taken first expiry first; what the lots cannot cover
 * (stock allowed to go negative) is taken from no lot.
 */
export function takeFromLots(
  onHand: Decimal,
  lots: readonly LotStock[],
  amount: Decimal,
): LotTake[] {
  const zero = quantity('0');
  const inLots = Decimal.sum(
    lots.map((l) => l.remaining),
    QUANTITY_SCALE,
  );
  const loose = onHand.subtract(inLots);
  let left = amount.subtract(loose.isPositive() ? loose : zero);
  const takes: LotTake[] = [];
  const ordered = [...lots].sort(
    (a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.id.localeCompare(b.id),
  );
  for (const lot of ordered) {
    if (!left.isPositive()) break;
    if (!lot.remaining.isPositive()) continue;
    const take = lot.remaining.compare(left) < 0 ? lot.remaining : left;
    takes.push({ lotId: lot.id, quantity: take });
    left = left.subtract(take);
  }
  return takes;
}

export interface LotTaken {
  readonly lotId: string;
  readonly expiryDate: string;
  /** What this sale still holds from the lot: taken less already put back. */
  readonly held: Decimal;
}

/** Where `amount` coming back from a sale goes: the lots it came from, latest expiry first. */
export function putBackToLots(taken: readonly LotTaken[], amount: Decimal): LotTake[] {
  let left = amount;
  const back: LotTake[] = [];
  const ordered = [...taken].sort(
    (a, b) => b.expiryDate.localeCompare(a.expiryDate) || b.lotId.localeCompare(a.lotId),
  );
  for (const lot of ordered) {
    if (!left.isPositive()) break;
    if (!lot.held.isPositive()) continue;
    const put = lot.held.compare(left) < 0 ? lot.held : left;
    back.push({ lotId: lot.lotId, quantity: put });
    left = left.subtract(put);
  }
  return back;
}

export type ExpiryState = 'expired' | 'soon' | 'ok';

/** Expired on its expiry date's next day; "soon" within the warning days, today included. */
export function expiryState(expiryDate: string, today: string, warningDays: number): ExpiryState {
  if (expiryDate < today) return 'expired';
  return daysBetween(today, expiryDate) <= warningDays ? 'soon' : 'ok';
}

/** Whole days from one calendar date to another (both at UTC midnight, so the division is exact). */
export function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.trunc(ms / 86_400_000);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A price less a percentage, to the piastre. */
export function markedDown(price: Decimal, percent: number): Decimal {
  return price
    .rescale(6)
    .multiply(Decimal.parse(String(100 - percent), 0), 'none')
    .divide(Decimal.parse('100', 0), 'nearest')
    .rescale(MONEY_SCALE, 'nearest');
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

export type PriceSource = 'base' | 'all_branches' | 'branch' | 'markdown';

export interface StorePriceRow {
  readonly id: string;
  readonly productId: string;
  readonly branchId: string | null;
  readonly kind: 'price' | 'markdown';
  readonly price: Decimal;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  /** A markdown's lot has sold out: the markdown no longer applies. */
  readonly spent?: boolean;
}

export interface EffectivePrice {
  readonly price: Decimal;
  readonly source: PriceSource;
  readonly priceId: string | null;
}

function rank(row: StorePriceRow): number {
  if (row.kind === 'markdown') return 3;
  return row.branchId === null ? 1 : 2;
}

/** The price a product sells at in a branch at a moment. */
export function effectivePrice(
  base: Decimal,
  rows: readonly StorePriceRow[],
  branchId: string,
  at: Date,
): EffectivePrice {
  let best: StorePriceRow | null = null;
  for (const row of rows) {
    if (row.branchId !== null && row.branchId !== branchId) continue;
    if (row.startsAt > at || (row.endsAt !== null && row.endsAt <= at) || row.spent) continue;
    if (
      best === null ||
      rank(row) > rank(best) ||
      (rank(row) === rank(best) && row.startsAt > best.startsAt)
    )
      best = row;
  }
  if (best === null) return { price: base, source: 'base', priceId: null };
  return {
    price: best.price,
    source:
      best.kind === 'markdown' ? 'markdown' : best.branchId === null ? 'all_branches' : 'branch',
    priceId: best.id,
  };
}
