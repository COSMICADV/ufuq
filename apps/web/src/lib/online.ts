/**
 * 1to1OS Business — supermarket phase 4: online orders. The public order
 * page's calls (no session), the branch's (picking, riders, cash), the
 * owner's morning, and the cart's sums (the server prices everything again).
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { lineMinor, milli, minor } from './supermarket';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

export type OnlineStatus =
  | 'placed'
  | 'picking'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'settled'
  | 'cancelled';
export type PayKind = 'cash' | 'card';
export type LineState = 'waiting' | 'picked' | 'swapped' | 'missing';

/** The order's road, for the customer's tracker and the board's columns. */
export const ONLINE_STEPS: readonly OnlineStatus[] = [
  'placed',
  'picking',
  'ready',
  'out_for_delivery',
  'delivered',
];

// --- The public page --------------------------------------------------------------

export interface ShopProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly price: string;
  readonly sold_by_weight: boolean;
}

export interface Shop {
  readonly company: string;
  readonly branch: string;
  readonly currency: string;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
  readonly products: readonly ShopProduct[];
}

export interface Tracking {
  readonly id: string;
  readonly number: number;
  readonly status: OnlineStatus;
  readonly branch: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly subtotal: string;
  readonly delivery_fee: string;
  readonly total: string;
  readonly payment: PayKind;
  readonly placed_at: string;
  readonly lines: readonly {
    readonly name_ar: string;
    readonly name_en: string;
    readonly quantity: string;
    readonly state: LineState;
    readonly swap: { readonly name_ar: string; readonly name_en: string } | null;
    readonly charge: string;
  }[];
}

export function loadShop(
  locale: Locale,
  slug: string,
  q: string,
  signal?: AbortSignal,
): Promise<Shop> {
  return fetchOne<Shop>(`/public/shop/${encodeURIComponent(slug)}`, {
    ...opts(locale, signal),
    query: q.trim() ? { q: q.trim() } : {},
  });
}

export interface PlaceInput {
  readonly client_key: string;
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly note?: string;
  readonly payment: PayKind;
  readonly lines: readonly { readonly product_id: string; readonly quantity: string }[];
}

export function placeOrder(locale: Locale, slug: string, body: PlaceInput): Promise<Tracking> {
  return fetchOne<Tracking>(`/public/shop/${encodeURIComponent(slug)}/orders`, {
    locale,
    method: 'POST',
    body,
  });
}

export function trackOrder(
  locale: Locale,
  slug: string,
  id: string,
  signal?: AbortSignal,
): Promise<Tracking> {
  return fetchOne<Tracking>(
    `/public/shop/${encodeURIComponent(slug)}/orders/${encodeURIComponent(id)}`,
    opts(locale, signal),
  );
}

/** One cart line: a product and how much of it (pieces, or kilos to three places). */
export interface CartLine {
  readonly product: ShopProduct;
  readonly quantity: string;
}

/** The step the + and − buttons move by: a piece, or a quarter kilo. */
export function stepOf(product: Pick<ShopProduct, 'sold_by_weight'>): string {
  return product.sold_by_weight ? '0.250' : '1';
}

/** Add (or take away) one step; a line that reaches nothing leaves the cart. */
export function bump(
  cart: readonly CartLine[],
  product: ShopProduct,
  direction: 1 | -1,
): CartLine[] {
  const step = milli(stepOf(product));
  const found = cart.find((l) => l.product.id === product.id);
  const next = (found ? milli(found.quantity) : 0n) + step * BigInt(direction);
  const rest = cart.filter((l) => l.product.id !== product.id);
  if (next <= 0n) return rest;
  const quantity = `${String(next / 1000n)}.${String(next % 1000n).padStart(3, '0')}`;
  const line = { product, quantity };
  return found ? cart.map((l) => (l.product.id === product.id ? line : l)) : [...rest, line];
}

export interface CartTotals {
  readonly subtotal: bigint;
  readonly fee: bigint;
  readonly total: bigint;
  /** Short of the smallest order, by this much (0 when it is enough). */
  readonly short: bigint;
}

export function cartTotals(cart: readonly CartLine[], fee: string, minOrder: string): CartTotals {
  const subtotal = cart.reduce(
    (sum, l) => sum + lineMinor(milli(l.quantity), minor(l.product.price)),
    0n,
  );
  const deliveryFee = subtotal > 0n ? minor(fee) : 0n;
  const min = minor(minOrder);
  return {
    subtotal,
    fee: deliveryFee,
    total: subtotal + deliveryFee,
    short: subtotal < min ? min - subtotal : 0n,
  };
}

// --- The branch ---------------------------------------------------------------------

export interface OnlineLine {
  readonly id: string;
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly quantity: string;
  readonly unit_price: string;
  readonly state: LineState;
  readonly picked_quantity: string | null;
  readonly swap: {
    readonly product_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly unit_price: string;
  } | null;
  readonly charge: string;
}

export interface OnlineOrder {
  readonly id: string;
  readonly number: number;
  readonly status: OnlineStatus;
  readonly branch: { readonly id: string; readonly name: string };
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string };
  readonly address: string;
  readonly note: string | null;
  readonly payment: PayKind;
  readonly paid_by: PayKind | null;
  readonly subtotal: string;
  readonly delivery_fee: string;
  readonly total: string;
  readonly picker: { readonly id: string; readonly name: string } | null;
  readonly rider: { readonly id: string; readonly name: string } | null;
  readonly sale: { readonly id: string; readonly number: number } | null;
  readonly cancel_reason: string | null;
  readonly placed_at: string;
  readonly picking_at: string | null;
  readonly ready_at: string | null;
  readonly out_at: string | null;
  readonly delivered_at: string | null;
  readonly settled_at: string | null;
  readonly cancelled_at: string | null;
  readonly lines: readonly OnlineLine[];
}

export function loadOnlineOrders(
  locale: Locale,
  view: 'active' | 'done' | 'mine',
  branchId: string | null,
  signal?: AbortSignal,
): Promise<OnlineOrder[]> {
  return fetchOne<OnlineOrder[]>('/supermarket/online/orders', {
    ...opts(locale, signal),
    query: { view, ...(branchId ? { branch_id: branchId } : {}) },
  });
}

function act(locale: Locale, id: string, step: string, body?: unknown): Promise<OnlineOrder> {
  return fetchOne<OnlineOrder>(`/supermarket/online/orders/${id}/${step}`, {
    locale,
    method: 'POST',
    body: body ?? {},
  });
}

export const startPicking = (locale: Locale, id: string): Promise<OnlineOrder> =>
  act(locale, id, 'pick');
export const markReady = (locale: Locale, id: string): Promise<OnlineOrder> =>
  act(locale, id, 'ready');
export const takeOut = (locale: Locale, id: string): Promise<OnlineOrder> => act(locale, id, 'out');
export const bringBack = (locale: Locale, id: string): Promise<OnlineOrder> =>
  act(locale, id, 'back');
export const markDelivered = (locale: Locale, id: string, paidBy: PayKind): Promise<OnlineOrder> =>
  act(locale, id, 'delivered', { paid_by: paidBy });
export const giveRider = (locale: Locale, id: string, riderId: string): Promise<OnlineOrder> =>
  act(locale, id, 'rider', { rider_id: riderId });
export const cancelOnline = (locale: Locale, id: string, reason: string): Promise<OnlineOrder> =>
  act(locale, id, 'cancel', { reason });

export function pickLine(
  locale: Locale,
  id: string,
  lineId: string,
  body: { readonly quantity: string; readonly product_id?: string },
): Promise<OnlineOrder> {
  return fetchOne<OnlineOrder>(`/supermarket/online/orders/${id}/lines/${lineId}`, {
    locale,
    method: 'PUT',
    body,
  });
}

export interface Rider {
  readonly id: string;
  readonly name: string;
  readonly out: number;
}

export function loadRiders(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<Rider[]> {
  return fetchOne<Rider[]>('/supermarket/online/riders', {
    ...opts(locale, signal),
    query: branchId ? { branch_id: branchId } : {},
  });
}

export interface SettlementPreview {
  readonly rider: { readonly id: string; readonly name: string };
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly total: string;
    readonly paid_by: PayKind;
    readonly delivered_at: string | null;
  }[];
  readonly expected_cash: string;
  readonly card_total: string;
}

export interface Settlement extends SettlementPreview {
  readonly id: string;
  readonly counted_cash: string;
  readonly difference: string;
  readonly sales: readonly { readonly id: string; readonly number: number }[];
}

export function loadSettlement(
  locale: Locale,
  riderId: string,
  signal?: AbortSignal,
): Promise<SettlementPreview> {
  return fetchOne<SettlementPreview>('/supermarket/online/settlement', {
    ...opts(locale, signal),
    query: { rider_id: riderId },
  });
}

export function settleRider(
  locale: Locale,
  body: {
    readonly client_key: string;
    readonly rider_id: string;
    readonly counted_cash: string;
    readonly note?: string;
  },
): Promise<Settlement> {
  return fetchOne<Settlement>('/supermarket/online/settlements', { locale, method: 'POST', body });
}

// --- Setup ----------------------------------------------------------------------------

export interface OnlineSettings {
  readonly branch: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly slug: string | null;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
}

export function loadOnlineSettings(
  locale: Locale,
  signal?: AbortSignal,
): Promise<OnlineSettings[]> {
  return fetchOne<OnlineSettings[]>('/supermarket/online/settings', opts(locale, signal));
}

export function saveOnlineSettings(
  locale: Locale,
  branchId: string,
  body: {
    readonly enabled: boolean;
    readonly delivery_fee: string;
    readonly min_order: string;
    readonly note: string | null;
  },
): Promise<OnlineSettings[]> {
  return fetchOne<OnlineSettings[]>(`/supermarket/online/settings/${branchId}`, {
    locale,
    method: 'PUT',
    body,
  });
}

/** The page's address, to share on WhatsApp or print as a QR code. */
export function shopLink(origin: string, locale: Locale, slug: string): string {
  return `${origin}/${locale}/shop/${slug}`;
}

export function loadCovers(
  locale: Locale,
  signal?: AbortSignal,
): Promise<Record<string, string[]>> {
  return fetchOne<Record<string, string[]>>('/supermarket/team/covers', opts(locale, signal));
}

export function saveCovers(
  locale: Locale,
  employeeId: string,
  branchIds: readonly string[],
): Promise<Record<string, string[]>> {
  return fetchOne<Record<string, string[]>>(`/supermarket/team/${employeeId}/covers`, {
    locale,
    method: 'PUT',
    body: { branch_ids: branchIds },
  });
}

// --- The owner's morning ------------------------------------------------------------

export interface BranchDay {
  readonly branch: { readonly id: string; readonly name: string };
  readonly sales: string;
  readonly baskets: number;
  readonly average: string;
  readonly margin_percent: string | null;
  readonly online_sales: string;
  readonly online_orders: number;
  readonly cash_difference: string;
  readonly waste: string;
  readonly near_expiry: number;
  readonly below_minimum: number;
}

export interface Morning {
  readonly date: string;
  readonly totals: Omit<BranchDay, 'branch'>;
  readonly branches: readonly BranchDay[];
  readonly attention: {
    readonly tills_with_difference: number;
    readonly lots_expiring: number;
    readonly below_minimum: number;
    readonly late_deliveries: number;
    readonly riders_unsettled: number;
    readonly orders_waiting: number;
  };
}

export function loadMorning(
  locale: Locale,
  date: string | null,
  signal?: AbortSignal,
): Promise<Morning> {
  return fetchOne<Morning>('/supermarket/dashboard', {
    ...opts(locale, signal),
    query: date ? { date } : {},
  });
}

/** A day before the given one (YYYY-MM-DD), for "yesterday". */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d - 1));
  return t.toISOString().slice(0, 10);
}
