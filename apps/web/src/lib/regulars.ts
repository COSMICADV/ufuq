/**
 * 1to1OS Business — the cafe, phase 3: regulars. The company's one customer
 * list (shared with its store), and the stamp card read and set up from the
 * restaurant side. The server checks every rule again.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

export interface Regular {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly notes: string | null;
  readonly archived: boolean;
  readonly created_at: string;
}

export interface RegularDetail extends Regular {
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly type: string;
    readonly status: string;
    readonly total: string;
    readonly at: string;
  }[];
}

export function findRegulars(locale: Locale, q: string, signal?: AbortSignal): Promise<Regular[]> {
  return fetchOne<Regular[]>('/customers', {
    ...opts(locale, signal),
    query: q.trim() ? { q: q.trim() } : {},
  });
}

/** One customer by phone; rejects with 404 when there is none. */
export function regularByPhone(locale: Locale, phone: string): Promise<Regular> {
  return fetchOne<Regular>('/customers/lookup', { locale, query: { phone } });
}

export function addRegular(
  locale: Locale,
  body: { readonly phone: string; readonly name: string },
): Promise<Regular> {
  return fetchOne<Regular>('/customers', { locale, method: 'POST', body });
}

export function loadRegular(
  locale: Locale,
  id: string,
  signal?: AbortSignal,
): Promise<RegularDetail> {
  return fetchOne<RegularDetail>(`/customers/${id}`, opts(locale, signal));
}

// --- The stamp card -------------------------------------------------------------

export interface StampProgram {
  readonly name: string;
  readonly stamps_needed: number;
  readonly active: boolean;
  readonly item_ids: readonly string[];
}

export interface StampCard {
  readonly customer_id: string;
  readonly stamps: number;
  /** Null without a stamp card switched on. */
  readonly needed: number | null;
  readonly full: boolean;
  readonly entries: readonly {
    readonly id: string;
    readonly kind: 'earn' | 'redeem' | 'cancel' | 'adjust';
    readonly stamps: number;
    readonly order: { readonly id: string; readonly number: number } | null;
    readonly note: string | null;
    readonly at: string;
  }[];
}

export function loadStampProgram(
  locale: Locale,
  signal?: AbortSignal,
): Promise<{ program: StampProgram | null }> {
  return fetchOne<{ program: StampProgram | null }>('/restaurant/loyalty', opts(locale, signal));
}

export function saveStampProgram(
  locale: Locale,
  body: StampProgram,
): Promise<{ program: StampProgram | null }> {
  return fetchOne<{ program: StampProgram | null }>('/restaurant/loyalty', {
    locale,
    method: 'PUT',
    body,
  });
}

export function loadStampCard(
  locale: Locale,
  customerId: string,
  signal?: AbortSignal,
): Promise<StampCard> {
  return fetchOne<StampCard>(`/restaurant/loyalty/cards/${customerId}`, opts(locale, signal));
}

export function adjustStamps(
  locale: Locale,
  customerId: string,
  body: { readonly stamps: number; readonly note: string },
): Promise<StampCard> {
  return fetchOne<StampCard>(`/restaurant/loyalty/cards/${customerId}/adjust`, {
    locale,
    method: 'POST',
    body,
  });
}

/** "7 / 10": stamps against the number for a free item. */
export function stampText(card: Pick<StampCard, 'stamps' | 'needed'>): string {
  return card.needed === null
    ? String(card.stamps)
    : `${String(card.stamps)} / ${String(card.needed)}`;
}

/**
 * The cart lines a full card may make free: those whose item is on the card.
 * Returned as their index in the cart, which is what the order names.
 */
export function freeLineChoices(
  lines: readonly { readonly itemId: string }[],
  program: Pick<StampProgram, 'active' | 'item_ids'> | null,
): number[] {
  if (!program?.active) return [];
  const on = new Set(program.item_ids);
  return lines.flatMap((l, i) => (on.has(l.itemId) ? [i] : []));
}

/** Stamps an order will earn: its units on the card, less the free one. */
export function stampsToEarn(
  lines: readonly { readonly itemId: string; readonly quantity: number }[],
  program: Pick<StampProgram, 'active' | 'item_ids'> | null,
  freeUnits: number,
): number {
  if (!program?.active) return 0;
  const on = new Set(program.item_ids);
  const units = lines.reduce((sum, l) => (on.has(l.itemId) ? sum + l.quantity : sum), 0);
  return Math.max(0, units - freeUnits);
}
