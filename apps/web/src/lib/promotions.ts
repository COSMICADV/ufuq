/**
 * Supermarket promotions at the till: the same rules the server applies
 * (`apps/api/src/supermarket/customer-rules.ts`), in piastres and thousandths
 * so no float ever touches money. The server works every sale out again; the
 * till's answer is what it shows, and what it charges when it is offline.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { lineMinor, minor } from './supermarket';

export type PromotionKind = 'percent' | 'amount' | 'multibuy' | 'buy_get';
export type PromotionStatus = 'scheduled' | 'running' | 'ended';

export interface Promotion {
  readonly id: string;
  readonly name: string;
  readonly kind: PromotionKind;
  readonly percent: string | null;
  readonly amount: string | null;
  readonly bundle_qty: number | null;
  readonly bundle_price: string | null;
  readonly buy_qty: number | null;
  readonly get_qty: number | null;
  readonly product_ids: readonly string[];
  readonly branch_ids: readonly string[];
  readonly starts_at: string;
  readonly ends_at: string | null;
  readonly days: readonly number[];
  readonly time_from: string | null;
  readonly time_to: string | null;
  readonly status: PromotionStatus;
}

export type PromotionInput = Omit<Promotion, 'id' | 'status' | 'starts_at' | 'ends_at'> & {
  readonly starts_at?: string;
  readonly ends_at?: string | null;
};

const BASE = '/supermarket/promotions';

export function loadTillPromotions(locale: Locale, signal?: AbortSignal): Promise<Promotion[]> {
  return fetchOne<Promotion[]>(`${BASE}/till`, { locale, ...(signal ? { signal } : {}) });
}

export function loadPromotions(
  locale: Locale,
  history: boolean,
  signal?: AbortSignal,
): Promise<Promotion[]> {
  return fetchOne<Promotion[]>(BASE, {
    locale,
    query: { history: history ? 'true' : 'false' },
    ...(signal ? { signal } : {}),
  });
}

export function savePromotion(
  locale: Locale,
  id: string | null,
  body: PromotionInput,
): Promise<Promotion> {
  return fetchOne<Promotion>(id ? `${BASE}/${id}` : BASE, {
    locale,
    method: id ? 'PUT' : 'POST',
    body,
  });
}

export function endPromotion(locale: Locale, id: string): Promise<Promotion> {
  return fetchOne<Promotion>(`${BASE}/${id}/end`, { locale, method: 'POST' });
}

// --- The rules ------------------------------------------------------------------------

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

export function runs(p: Promotion, branchId: string, at: Date, timeZone: string): boolean {
  if (p.status === 'ended') return false;
  if (Date.parse(p.starts_at) > at.getTime()) return false;
  if (p.ends_at && Date.parse(p.ends_at) <= at.getTime()) return false;
  if (p.branch_ids.length > 0 && !p.branch_ids.includes(branchId)) return false;
  const clock = localClock(at, timeZone);
  if (p.days.length > 0 && !p.days.includes(clock.weekday)) return false;
  if (p.time_from && p.time_to && (clock.time < p.time_from || clock.time >= p.time_to))
    return false;
  return true;
}

/** What one promotion takes off a line, in piastres; quantity in thousandths. */
export function discountMinor(p: Promotion, quantityMilli: bigint, priceMinor: bigint): bigint {
  const gross = lineMinor(quantityMilli, priceMinor);
  let off = 0n;
  const whole = quantityMilli % 1000n === 0n ? quantityMilli / 1000n : null;
  if (p.kind === 'percent' && p.percent) {
    const value = gross * minor(p.percent);
    const q = value / 10000n;
    off = (value % 10000n) * 2n >= 10000n ? q + 1n : q;
  } else if (p.kind === 'amount' && p.amount) {
    const each = minor(p.amount) > priceMinor ? priceMinor : minor(p.amount);
    off = lineMinor(quantityMilli, each);
  } else if (p.kind === 'multibuy' && p.bundle_qty && p.bundle_price && whole !== null) {
    const groups = whole / BigInt(p.bundle_qty);
    const saving = BigInt(p.bundle_qty) * priceMinor - minor(p.bundle_price);
    if (groups > 0n && saving > 0n) off = groups * saving;
  } else if (p.kind === 'buy_get' && p.buy_qty && p.get_qty && whole !== null) {
    const groups = whole / BigInt(p.buy_qty + p.get_qty);
    if (groups > 0n) off = groups * BigInt(p.get_qty) * priceMinor;
  }
  if (off > gross) off = gross;
  return off < 0n ? 0n : off;
}

/** The best running promotion for a product on a line (the first on a tie). */
export function bestFor(
  promotions: readonly Promotion[],
  productId: string,
  quantityMilli: bigint,
  priceMinor: bigint,
): { readonly promotion: Promotion; readonly discount: bigint } | null {
  let best: { promotion: Promotion; discount: bigint } | null = null;
  for (const p of promotions) {
    if (!p.product_ids.includes(productId)) continue;
    const discount = discountMinor(p, quantityMilli, priceMinor);
    if (discount > 0n && (best === null || discount > best.discount))
      best = { promotion: p, discount };
  }
  return best;
}
