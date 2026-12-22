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
export const REASON_KINDS = ['cancel', 'refund'] as const;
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
