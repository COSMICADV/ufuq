/**
 * Business subscription rules — pure, so every date edge can be tested
 * without a database.
 *
 * A company's state is computed from its dates, never stored, so nothing has
 * to flip it on time:
 *
 *   - `free`     the plan costs nothing: never billed, never locked.
 *   - `trialing` inside the trial and not yet paid past it.
 *   - `active`   paid until a date still in the future.
 *   - `past_due` the paid period (or trial) ended, but the grace days have not.
 *   - `locked`   the grace days ended too: only billing and sign-in stay open.
 *
 * Money is handled in piasters (integer hundredths) so no amount is ever a
 * float sum.
 */

import { Decimal } from '@ufuq/money';

export const PLAN_FEATURES = ['hr', 'industry'] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const BILLING_PERIODS = ['monthly', 'yearly'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

export type SubscriptionState = 'free' | 'trialing' | 'active' | 'past_due' | 'locked';

const DAY_MS = 86_400_000;

/** Days before the due date the first reminder goes out. */
export const REMIND_DAYS_BEFORE = 7;

export interface PlanPrice {
  readonly pricing: 'per_user' | 'flat';
  /** Price per month, as stored (a decimal string or number). */
  readonly monthlyPrice: string | number;
  /** Price per month when paying a year at a time; null means the monthly price. */
  readonly yearlyPrice: string | number | null;
}

/** A stored or submitted amount (at most two decimals) as integer piasters; anything else is 0. */
export function toPiasters(value: string | number | { toString(): string }): number {
  try {
    const units = Decimal.parse(String(value), 2).units;
    return units < 0n ? 0 : Number(units);
  } catch {
    return 0;
  }
}

/** Piasters as the two-decimal string the API and the database carry. */
export function piastersToAmount(piasters: number): string {
  return Decimal.fromUnits(BigInt(piasters), 2).toString();
}

export function isFreePlan(plan: PlanPrice): boolean {
  return toPiasters(plan.monthlyPrice) === 0 && toPiasters(plan.yearlyPrice ?? 0) === 0;
}

/**
 * What one payment for `period` costs, in piasters. Per-user plans count the
 * company's active users (at least one); a yearly payment is twelve months at
 * the yearly per-month price.
 */
export function chargeFor(plan: PlanPrice, period: BillingPeriod, activeUsers: number): number {
  const users = plan.pricing === 'flat' ? 1 : Math.max(1, Math.floor(activeUsers));
  const perMonth =
    period === 'yearly'
      ? toPiasters(plan.yearlyPrice ?? plan.monthlyPrice)
      : toPiasters(plan.monthlyPrice);
  return perMonth * users * (period === 'yearly' ? 12 : 1);
}

/** `date` plus whole calendar months, clamped to the month's last day (Jan 31 + 1 = Feb 28/29). */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export interface SubscriptionDates {
  readonly free: boolean;
  readonly trialEndsAt: Date | null;
  readonly paidUntil: Date | null;
  readonly graceDays: number;
  /** When the subscription row was made: the due date if it has neither a trial nor a payment. */
  readonly startedAt: Date;
}

export interface StateResult {
  readonly state: SubscriptionState;
  /** When payment is (or was) due; null on a free plan. */
  readonly dueAt: Date | null;
  /** When access locks if nothing is paid; null on a free plan. */
  readonly lockAt: Date | null;
}

/** The end of what is covered: the later of the trial and the paid period. */
export function coveredUntil(
  s: Pick<SubscriptionDates, 'trialEndsAt' | 'paidUntil' | 'startedAt'>,
): Date {
  const ends = [s.trialEndsAt, s.paidUntil].filter((d): d is Date => d !== null);
  if (ends.length === 0) return s.startedAt;
  return new Date(Math.max(...ends.map((d) => d.getTime())));
}

export function computeState(s: SubscriptionDates, now: Date): StateResult {
  if (s.free) return { state: 'free', dueAt: null, lockAt: null };
  const dueAt = coveredUntil(s);
  const lockAt = addDays(dueAt, Math.max(0, s.graceDays));
  const t = now.getTime();
  const covered = s.trialEndsAt !== null || s.paidUntil !== null;
  if (covered && t < dueAt.getTime()) {
    const paidPastTrial =
      s.paidUntil !== null && (s.trialEndsAt === null || s.paidUntil >= s.trialEndsAt);
    return { state: paidPastTrial ? 'active' : 'trialing', dueAt, lockAt };
  }
  if (t < lockAt.getTime()) return { state: 'past_due', dueAt, lockAt };
  return { state: 'locked', dueAt, lockAt };
}

/**
 * The period a new payment covers: it starts where the current cover ends (so
 * paying early never loses days, and paying in a trial starts after it), or
 * now if that is already past.
 */
export function nextPeriod(
  s: Pick<SubscriptionDates, 'trialEndsAt' | 'paidUntil'>,
  period: BillingPeriod,
  now: Date,
): { start: Date; end: Date } {
  const ends = [s.trialEndsAt, s.paidUntil, now].filter((d): d is Date => d !== null);
  const start = new Date(Math.max(...ends.map((d) => d.getTime())));
  return { start, end: addMonths(start, period === 'yearly' ? 12 : 1) };
}

/** Which reminder, if any, is due now. Each is sent once per due date. */
export function reminderDue(
  state: StateResult,
  sent: { readonly remindedFor: Date | null; readonly remindedDueFor: Date | null },
  now: Date,
): 'upcoming' | 'due' | null {
  if (state.dueAt === null || state.state === 'locked') return null;
  const due = state.dueAt.getTime();
  const t = now.getTime();
  if (t >= due) return sent.remindedDueFor?.getTime() === due ? null : 'due';
  if (t >= due - REMIND_DAYS_BEFORE * DAY_MS)
    return sent.remindedFor?.getTime() === due ? null : 'upcoming';
  return null;
}

/**
 * The plan feature each API area needs. Areas not listed are part of the HR
 * suite every plan includes (or are account, settings and billing routes).
 */
const FEATURE_BY_AREA: Readonly<Record<string, PlanFeature>> = {
  medical: 'industry',
  gym: 'industry',
  // The supermarket sells from stock, so it needs what stock needs.
  supermarket: 'industry',
  warehouses: 'industry',
  inventory: 'industry',
  products: 'industry',
  'product-categories': 'industry',
  'stock-movements': 'industry',
  suppliers: 'industry',
  qr: 'industry',
};

/** What stays reachable while locked: signing in and out, the account, and paying. */
// A gym member's own screens belong to the gym's plan, not to the member's own account.
const OPEN_WHEN_LOCKED = new Set(['auth', 'billing', 'business-identity', 'health', 'member']);

/** The first path segment after the API prefix: `/api/v1/medical/queue` → `medical`. */
export function areaOf(path: string, prefix: string): string {
  const clean = path.split('?')[0] ?? '';
  const base = `/${prefix.replace(/^\/|\/$/g, '')}/`;
  const rest = clean.startsWith(base) ? clean.slice(base.length) : clean.replace(/^\//, '');
  return rest.split('/')[0] ?? '';
}

export type AccessDecision = 'allow' | 'locked' | 'feature';

export function decideAccess(
  area: string,
  method: string,
  state: SubscriptionState,
  features: readonly string[],
): AccessDecision {
  if (state === 'locked') {
    if (!OPEN_WHEN_LOCKED.has(area)) return 'locked';
    // The identity (logo, name) stays readable for the lock screen, not editable.
    if (area === 'business-identity' && method.toUpperCase() !== 'GET') return 'locked';
    return 'allow';
  }
  const needed = FEATURE_BY_AREA[area];
  if (needed && !features.includes(needed)) return 'feature';
  return 'allow';
}

/** A globally unique, readable invoice number: INV-YYMM-XXXXXXXX (from the payment id). */
export function invoiceNumber(paymentId: string, paidAt: Date): string {
  const yy = String(paidAt.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(paidAt.getUTCMonth() + 1).padStart(2, '0');
  const tail = paymentId.replace(/-/g, '').slice(-8).toUpperCase();
  return `INV-${yy}${mm}-${tail}`;
}
