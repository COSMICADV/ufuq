/**
 * 1to1OS Business — Supermarket fresh food (phase 2b): the shapes
 * /supermarket/fresh returns and the calls its screens make. Money and
 * quantities stay decimal strings; the server checks everything again.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { ean13CheckDigit } from './supermarket';
import type { PriceSource } from './supermarket';

export const MARKDOWN_PERCENTS = [10, 20, 25, 30, 40, 50, 70] as const;

export interface FreshSettings {
  readonly scale_prefix: string;
  readonly expiry_warning_days: number;
}

export interface FreshOptions {
  readonly settings: FreshSettings;
  readonly today: string;
  readonly branches: readonly {
    readonly id: string;
    readonly name: string;
    readonly warehouse_id: string | null;
  }[];
  readonly warehouses: readonly {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
  }[];
  readonly products: readonly FreshProduct[];
}

export interface FreshProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  readonly price: string;
  readonly sold_by_weight: boolean;
}

export type ExpiryState = 'expired' | 'soon' | 'ok';

export interface StockLot {
  readonly id: string;
  readonly product: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
    readonly unit: string;
    readonly sold_by_weight: boolean;
  };
  readonly warehouse: { readonly id: string; readonly name_ar: string; readonly name_en: string };
  readonly lot_code: string | null;
  readonly expiry_date: string;
  readonly days_left: number;
  readonly state: ExpiryState;
  readonly received: string;
  readonly remaining: string;
  readonly unit_cost: string;
  readonly price: string | null;
  readonly markdown: {
    readonly id: string;
    readonly price: string;
    readonly ends_at: string;
  } | null;
}

export type PriceStatus = 'scheduled' | 'active' | 'ended' | 'cancelled';

export interface StorePrice {
  readonly id: string;
  readonly kind: 'price' | 'markdown';
  readonly product: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
  };
  readonly branch: { readonly id: string; readonly name: string } | null;
  readonly price: string;
  readonly base_price: string;
  readonly starts_at: string;
  readonly ends_at: string | null;
  readonly status: PriceStatus;
  readonly note: string | null;
  readonly created_by: string;
  readonly created_at: string;
}

export interface LabelProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  readonly sold_by_weight: boolean;
  readonly barcode: string | null;
  readonly price: string;
  readonly base_price: string;
  readonly source: PriceSource;
  readonly changed: boolean;
}

export interface Labels {
  readonly date: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly products: readonly LabelProduct[];
}

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

const BASE = '/supermarket/fresh';

export function loadFreshOptions(locale: Locale, signal?: AbortSignal): Promise<FreshOptions> {
  return fetchOne<FreshOptions>(`${BASE}/options`, opts(locale, signal));
}

export function saveFreshSettings(
  locale: Locale,
  body: Partial<FreshSettings>,
): Promise<FreshSettings> {
  return fetchOne<FreshSettings>(`${BASE}/settings`, { locale, method: 'PATCH', body });
}

export function loadLots(
  locale: Locale,
  query: { readonly warehouse_id?: string; readonly show?: 'soon' | 'all' },
  signal?: AbortSignal,
): Promise<StockLot[]> {
  return fetchOne<StockLot[]>(`${BASE}/lots`, { ...opts(locale, signal), query: { ...query } });
}

export function markDown(locale: Locale, id: string, percent: number): Promise<StockLot> {
  return fetchOne<StockLot>(`${BASE}/lots/${id}/markdown`, {
    locale,
    method: 'POST',
    body: { percent },
  });
}

export function writeOff(
  locale: Locale,
  id: string,
  body: {
    readonly quantity: string;
    readonly reason: 'expired' | 'damaged' | 'other';
    readonly note?: string | null;
  },
): Promise<StockLot> {
  return fetchOne<StockLot>(`${BASE}/lots/${id}/write-off`, { locale, method: 'POST', body });
}

export function loadPrices(
  locale: Locale,
  query: {
    readonly product_id?: string;
    readonly branch_id?: string;
    readonly history?: 'true' | 'false';
  },
  signal?: AbortSignal,
): Promise<StorePrice[]> {
  return fetchOne<StorePrice[]>(`${BASE}/prices`, { ...opts(locale, signal), query: { ...query } });
}

export function createPrice(
  locale: Locale,
  body: {
    readonly product_id: string;
    readonly branch_id: string | null;
    readonly price: string;
    readonly starts_at?: string;
    readonly ends_at?: string | null;
    readonly note?: string | null;
  },
): Promise<StorePrice> {
  return fetchOne<StorePrice>(`${BASE}/prices`, { locale, method: 'POST', body });
}

export function cancelPrice(locale: Locale, id: string): Promise<StorePrice> {
  return fetchOne<StorePrice>(`${BASE}/prices/${id}/cancel`, { locale, method: 'POST' });
}

export function loadLabels(
  locale: Locale,
  query: { readonly branch_id?: string; readonly date?: string },
  signal?: AbortSignal,
): Promise<Labels> {
  return fetchOne<Labels>(`${BASE}/labels`, { ...opts(locale, signal), query: { ...query } });
}

export function labelsPrinted(
  locale: Locale,
  body: { readonly branch_id?: string; readonly product_ids: readonly string[] },
): Promise<{ printed: number }> {
  return fetchOne<{ printed: number }>(`${BASE}/labels/printed`, {
    locale,
    method: 'POST',
    body,
  });
}

// --- Pure helpers -------------------------------------------------------------------

/** The tone a lot's expiry state is shown in. */
export function expiryTone(state: ExpiryState): 'danger' | 'warning' | 'info' {
  if (state === 'expired') return 'danger';
  return state === 'soon' ? 'warning' : 'info';
}

export function priceTone(status: PriceStatus): 'success' | 'info' | 'cancelled' | 'warning' {
  if (status === 'active') return 'success';
  if (status === 'scheduled') return 'info';
  return status === 'cancelled' ? 'cancelled' : 'warning';
}

/**
 * The bars of an EAN-13 barcode (95 modules) for a shelf label: "1" a dark
 * module, "0" a light one. Null for anything that is not a valid EAN-13.
 */
export function ean13Modules(code: string): string | null {
  if (!/^[0-9]{13}$/.test(code)) return null;
  if (ean13CheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const L = [
    '0001101',
    '0011001',
    '0010011',
    '0111101',
    '0100011',
    '0110001',
    '0101111',
    '0111011',
    '0110111',
    '0001011',
  ];
  const G = [
    '0100111',
    '0110011',
    '0011011',
    '0100001',
    '0011101',
    '0111001',
    '0000101',
    '0010001',
    '0001001',
    '0010111',
  ];
  const R = [
    '1110010',
    '1100110',
    '1101100',
    '1000010',
    '1011100',
    '1001110',
    '1010000',
    '1000100',
    '1001000',
    '1110100',
  ];
  const parity = [
    'LLLLLL',
    'LLGLGG',
    'LLGGLG',
    'LLGGGL',
    'LGLLGG',
    'LGGLLG',
    'LGGGLL',
    'LGLGLG',
    'LGLGGL',
    'LGGLGL',
  ];
  const first = Number(code[0]);
  let bars = '101';
  for (let i = 1; i <= 6; i++) {
    const digit = Number(code[i]);
    bars += parity[first]?.[i - 1] === 'G' ? G[digit] : L[digit];
  }
  bars += '01010';
  for (let i = 7; i <= 12; i++) bars += R[Number(code[i])];
  return `${bars}101`;
}

/** A moment from a local date and time typed in a form, in the company's zone, as ISO 8601. */
export function zonedInstant(date: string, time: string, timeZone: string): string {
  // The zone's offset at that wall-clock time, found from how the zone shows the UTC guess.
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(guess);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
  const shown = Date.parse(
    `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:00Z`,
  );
  return new Date(guess.getTime() - (shown - guess.getTime())).toISOString();
}
