/**
 * 1to1OS Business — Restaurants & Cafés, phase R3: payments and shifts.
 *
 * Pure rules, no database.
 *
 *   - An order is paid by one or more payments (split bills) and may be
 *     partly or wholly refunded. A refund is its own row with a negative
 *     amount; nothing is edited.
 *   - A payment never takes more than is still due; a refund never gives
 *     back more than was paid with that method, net of earlier refunds.
 *   - A refund is the restaurant giving money back (a wrong dish, a
 *     complaint): it never makes the customer owe that money again. What is
 *     due is the total less everything paid, refunds aside.
 *   - A cashier's drawer should hold the shift's opening cash plus its cash
 *     payments less its cash refunds. What the method was called does not
 *     matter, only its kind when the money moved.
 */

import { Decimal } from '@ufuq/money';

export const PAYMENT_KINDS = ['cash', 'card', 'other'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export const REASON_KINDS = ['cancel', 'refund', 'discount'] as const;
export type ReasonKind = (typeof REASON_KINDS)[number];

export type PaymentStatus = 'unpaid' | 'partial' | 'paid' | 'partially_refunded' | 'refunded';

/** What the method every restaurant starts with is called, in the company's language. */
const CASH_NAMES: Readonly<Record<string, string>> = {
  ar: 'نقدي',
  en: 'Cash',
  fr: 'Espèces',
  it: 'Contanti',
  de: 'Bar',
};

/** The method every restaurant starts with; created on first use. */
export function defaultCashMethod(locale: string): { name: string; kind: PaymentKind } {
  return { name: CASH_NAMES[locale.trim().slice(0, 2)] ?? 'Cash', kind: 'cash' };
}

export interface MoneyRow {
  readonly methodId: string;
  readonly kind: PaymentKind;
  /** Positive for a payment, negative for a refund. */
  readonly amount: Decimal;
}

const zero = (): Decimal => Decimal.parse('0', 2);

export interface PaymentSummary {
  readonly paid: Decimal;
  /** Positive: what was given back. */
  readonly refunded: Decimal;
  readonly net: Decimal;
  readonly due: Decimal;
  readonly status: PaymentStatus;
}

export function summarize(total: Decimal, rows: readonly MoneyRow[]): PaymentSummary {
  let paid = zero();
  let refunded = zero();
  for (const row of rows) {
    if (row.amount.isPositive()) paid = paid.add(row.amount);
    else refunded = refunded.add(row.amount.negate());
  }
  const net = paid.subtract(refunded);
  const remaining = total.subtract(paid);
  const due = remaining.isPositive() ? remaining : zero();
  let status: PaymentStatus;
  if (refunded.isPositive()) status = net.isPositive() ? 'partially_refunded' : 'refunded';
  // An order with nothing to pay (a free item alone) is paid as it is.
  else if (!paid.isPositive()) status = total.isPositive() ? 'unpaid' : 'paid';
  else status = due.isPositive() ? 'partial' : 'paid';
  return { paid, refunded, net, due, status };
}

/** What each method has taken, net of its refunds. */
export function netByMethod(rows: readonly MoneyRow[]): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const row of rows) out.set(row.methodId, (out.get(row.methodId) ?? zero()).add(row.amount));
  return out;
}

/** What a shift's drawer should hold now. */
export function expectedCash(opening: Decimal, rows: readonly MoneyRow[]): Decimal {
  return rows
    .filter((row) => row.kind === 'cash')
    .reduce((sum, row) => sum.add(row.amount), opening);
}

/** A payment of `amount` against what is still `due`: null when it may be taken. */
export function paymentProblem(amount: Decimal, due: Decimal): 'invalid' | 'too_large' | null {
  if (!amount.isPositive()) return 'invalid';
  if (!due.isPositive() || amount.compare(due) > 0) return 'too_large';
  return null;
}

/** A refund of `amount` with a method that has taken `paidWithMethod` net. */
export function refundProblem(
  amount: Decimal,
  paidWithMethod: Decimal,
): 'invalid' | 'too_large' | null {
  if (!amount.isPositive()) return 'invalid';
  if (amount.compare(paidWithMethod) > 0) return 'too_large';
  return null;
}

// ---------------------------------------------------------------------------
// Splitting a bill by its items
// ---------------------------------------------------------------------------

/** An amount as whole piasters: shares are worked out exactly, never in floats. */
function minor(value: Decimal): bigint {
  return BigInt(value.rescale(2).toString().replace('.', ''));
}

/** a × b ÷ c, rounded half up; every value is zero or more. */
function share(a: bigint, b: bigint, c: bigint): bigint {
  return (a * b * 2n + c) / (c * 2n);
}

/**
 * Divide an amount over lines in proportion to their weights. The parts add
 * up to the amount exactly, and none is more than its line when the amount
 * is no more than the lines together.
 */
export function allocate(amount: Decimal, weights: readonly Decimal[]): Decimal[] {
  const whole = minor(amount);
  const all = weights.reduce((sum, w) => sum + minor(w), 0n);
  if (all === 0n) return weights.map(() => zero());
  let weight = 0n;
  let given = 0n;
  return weights.map((w) => {
    weight += minor(w);
    // Cumulative, so rounding never drifts and the last line closes the sum.
    const upTo = (whole * weight) / all;
    const part = upTo - given;
    given = upTo;
    return Decimal.fromUnits(part, 2);
  });
}

export interface BillLine {
  readonly id: string;
  readonly quantity: number;
  /** How many of them earlier payments already covered. */
  readonly paidQuantity: number;
  readonly lineTotal: Decimal;
}

export interface PickedItem {
  readonly itemId: string;
  readonly quantity: number;
}

/**
 * What the picked items cost: their share of the whole total, so the
 * discount, service and VAT are shared in proportion. The payment that covers
 * the last items takes everything still due, so shares never leave a piaster.
 */
export function itemsShare(input: {
  readonly lines: readonly BillLine[];
  readonly picked: readonly PickedItem[];
  readonly total: Decimal;
  readonly due: Decimal;
}): Decimal | 'empty' | 'not_found' | 'too_large' {
  if (input.picked.length === 0) return 'empty';
  const picked = new Map<string, number>();
  for (const p of input.picked) picked.set(p.itemId, (picked.get(p.itemId) ?? 0) + p.quantity);
  for (const [id, quantity] of picked) {
    const line = input.lines.find((l) => l.id === id);
    if (!line) return 'not_found';
    if (quantity > line.quantity - line.paidQuantity) return 'too_large';
  }
  const everything = input.lines.every(
    (l) => l.paidQuantity + (picked.get(l.id) ?? 0) === l.quantity,
  );
  if (everything) return input.due;
  let gross = 0n;
  let subtotal = 0n;
  for (const line of input.lines) {
    subtotal += minor(line.lineTotal);
    // A line's total is its unit price times its quantity, so this is exact.
    gross += (minor(line.lineTotal) / BigInt(line.quantity)) * BigInt(picked.get(line.id) ?? 0);
  }
  if (subtotal === 0n) return input.due;
  const part = Decimal.fromUnits(share(minor(input.total), gross, subtotal), 2);
  return part.compare(input.due) > 0 ? input.due : part;
}
