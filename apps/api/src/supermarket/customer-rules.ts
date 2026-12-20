/**
 * Supermarket, phase 3: customers, promotions and credit — the rules, with
 * no database in them. The till works the same promotions out in the
 * browser (`apps/web/src/lib/promotions.ts`); this is the one that decides.
 */
import { Decimal } from '@ufuq/money';

import { lineTotal, MONEY_SCALE, money } from './supermarket-rules.js';

// ---------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------

/**
 * A phone number as digits with the country code: an Egyptian mobile typed
 * as 01001234567, +20 100 123 4567 or 00201001234567 is 201001234567.
 * Null for anything that is not a phone number.
 */
export function normalizePhone(input: string): string | null {
  let digits = input.replace(/[\s().-]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  else if (/^0[0-9]{9,10}$/.test(digits)) digits = `20${digits.slice(1)}`;
  return /^[0-9]{8,15}$/.test(digits) ? digits : null;
}

// ---------------------------------------------------------------------------
// Promotions
// ---------------------------------------------------------------------------

export const PROMOTION_KINDS = ['percent', 'amount', 'multibuy', 'buy_get'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];

export interface PromotionRule {
  readonly id: string;
  readonly name: string;
  readonly kind: PromotionKind;
  readonly percent: Decimal | null;
  readonly amount: Decimal | null;
  readonly bundleQty: number | null;
  readonly bundlePrice: Decimal | null;
  readonly buyQty: number | null;
  readonly getQty: number | null;
  readonly productIds: ReadonlySet<string>;
  /** Empty: every branch. */
  readonly branchIds: ReadonlySet<string>;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  /** ISO weekdays; empty: every day. */
  readonly days: readonly number[];
  readonly timeFrom: string | null;
  readonly timeTo: string | null;
}

/** The local ISO weekday (1 Monday … 7 Sunday) and HH:MM of a moment. */
export function localClock(at: Date, timeZone: string): { weekday: number; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1;
  return { weekday, time: `${get('hour')}:${get('minute')}` };
}

/** Whether a promotion runs at this branch at this moment. */
export function promotionRuns(
  rule: PromotionRule,
  branchId: string,
  at: Date,
  timeZone: string,
): boolean {
  if (rule.startsAt > at || (rule.endsAt !== null && rule.endsAt <= at)) return false;
  if (rule.branchIds.size > 0 && !rule.branchIds.has(branchId)) return false;
  const clock = localClock(at, timeZone);
  if (rule.days.length > 0 && !rule.days.includes(clock.weekday)) return false;
  if (rule.timeFrom && rule.timeTo && (clock.time < rule.timeFrom || clock.time >= rule.timeTo))
    return false;
  return true;
}

function whole(q: Decimal): number | null {
  const text = q.toString();
  const [units, fraction = ''] = text.split('.');
  return /^0*$/.test(fraction) ? Number(units) : null;
}

/** What a promotion takes off one line, never more than the line. */
export function promotionDiscount(
  rule: PromotionRule,
  quantity: Decimal,
  unitPrice: Decimal,
): Decimal {
  const gross = lineTotal(quantity, unitPrice);
  const zero = Decimal.zero(MONEY_SCALE);
  let off = zero;
  if (rule.kind === 'percent' && rule.percent) {
    off = gross
      .rescale(8)
      .multiply(rule.percent.rescale(2), 'none')
      .divide(Decimal.parse('100', 0), 'nearest')
      .rescale(MONEY_SCALE, 'nearest');
  } else if (rule.kind === 'amount' && rule.amount) {
    const each = rule.amount.compare(unitPrice) > 0 ? unitPrice : rule.amount;
    off = lineTotal(quantity, each);
  } else if (rule.kind === 'multibuy' && rule.bundleQty && rule.bundlePrice) {
    const units = whole(quantity);
    if (units !== null) {
      const groups = Math.trunc(units / rule.bundleQty);
      const normal = lineTotal(Decimal.parse(String(rule.bundleQty), 3), unitPrice);
      const saving = normal.subtract(rule.bundlePrice.rescale(MONEY_SCALE));
      if (groups > 0 && saving.isPositive())
        off = saving.multiply(Decimal.parse(String(groups), 0), 'none').rescale(MONEY_SCALE);
    }
  } else if (rule.kind === 'buy_get' && rule.buyQty && rule.getQty) {
    const units = whole(quantity);
    if (units !== null) {
      const groups = Math.trunc(units / (rule.buyQty + rule.getQty));
      if (groups > 0) off = lineTotal(Decimal.parse(String(groups * rule.getQty), 3), unitPrice);
    }
  }
  if (off.compare(gross) > 0) off = gross;
  return off.isNegative() ? zero : off;
}

export interface AppliedPromotion {
  readonly promotionId: string;
  readonly name: string;
  readonly discount: Decimal;
}

/** The promotion that takes the most off this line (the first on a tie), or null. */
export function bestPromotion(
  rules: readonly PromotionRule[],
  productId: string,
  quantity: Decimal,
  unitPrice: Decimal,
): AppliedPromotion | null {
  let best: AppliedPromotion | null = null;
  for (const rule of rules) {
    if (!rule.productIds.has(productId)) continue;
    const discount = promotionDiscount(rule, quantity, unitPrice);
    if (!discount.isPositive()) continue;
    if (best === null || discount.compare(best.discount) > 0)
      best = { promotionId: rule.id, name: rule.name, discount };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Credit
// ---------------------------------------------------------------------------

export type CreditProblem = 'no_credit' | 'over_limit' | null;

/**
 * Whether a customer may take this much more on account: never without a
 * credit limit; beyond it only with a supervisor's approval.
 */
export function creditProblem(limit: Decimal, balance: Decimal, amount: Decimal): CreditProblem {
  if (!limit.isPositive()) return 'no_credit';
  return balance.add(amount).compare(limit) > 0 ? 'over_limit' : null;
}

/** Days since the oldest part of the balance that is still unpaid (first in, first paid). */
export function oldestUnpaidDays(
  entries: readonly { amount: Decimal; createdAt: Date }[],
  now: Date,
): number | null {
  let paid = Decimal.zero(MONEY_SCALE);
  for (const e of entries) if (e.amount.isNegative()) paid = paid.add(e.amount.negate());
  for (const e of [...entries].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (!e.amount.isPositive()) continue;
    if (paid.compare(e.amount) >= 0) {
      paid = paid.subtract(e.amount);
      continue;
    }
    return Math.trunc((now.getTime() - e.createdAt.getTime()) / 86_400_000);
  }
  return null;
}

/** A balance as money (the sum of the ledger). */
export function balanceOf(entries: readonly { amount: { toString(): string } }[]): Decimal {
  return Decimal.sum(
    entries.map((e) => money(e.amount)),
    MONEY_SCALE,
  );
}
