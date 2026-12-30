/**
 * 1to1OS Business — restaurants and cafes online (cafe phase 4). The public
 * menu page's calls (no session), the cart's sums (the server prices it all
 * again), and the restaurant's delivery screen: riders, the road, and the
 * rider's cash handed in at a till.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { choicesMinor } from './cafe';
import { cartTotals, fromMinor, toMinor } from './restaurant';
import type { MenuGroup, Order } from './restaurant';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

export type MenuMode = 'delivery' | 'pickup';
export type DoorPay = 'cash' | 'card';

// --- The public page --------------------------------------------------------------

export interface MenuPageItem {
  readonly id: string;
  readonly category_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly price: string;
  /** A timed offer running now; `price` is already less it. Older API: absent. */
  readonly offer?: { readonly name: string; readonly percent: string } | null;
  readonly full_price?: string;
  readonly sizes: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly full_price?: string;
  }[];
  readonly options: readonly {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly price: string;
  }[];
  readonly groups: readonly MenuGroup[];
}

export interface MenuPage {
  readonly company: string;
  readonly branch: string;
  readonly currency: string;
  readonly delivery: boolean;
  readonly pickup: boolean;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
  /** Areas with their own fee and smallest order. Older API: absent. */
  readonly zones?: readonly {
    readonly id: string;
    readonly name: string;
    readonly fee: string;
    readonly min_order: string;
  }[];
  readonly tax_rate: string;
  readonly prices_include_tax: boolean;
  readonly categories: readonly { readonly id: string; readonly name: string }[];
  readonly items: readonly MenuPageItem[];
}

export type MenuStep = 'received' | 'preparing' | 'ready' | 'on_the_way' | 'done' | 'cancelled';

export interface MenuTracking {
  readonly id: string;
  readonly number: number;
  readonly mode: MenuMode;
  readonly step: MenuStep;
  readonly branch: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly placed_at: string;
  readonly payment: DoorPay;
  readonly items: readonly {
    readonly name: string;
    readonly detail: string;
    readonly quantity: number;
    readonly line_total: string;
  }[];
  readonly subtotal: string;
  readonly tax: string;
  readonly prices_include_tax: boolean;
  readonly delivery_fee: string;
  readonly total: string;
}

/** The customer's road: delivery goes out on the road; pickup waits at the counter. */
export function stepsFor(mode: MenuMode): readonly MenuStep[] {
  return mode === 'delivery'
    ? ['received', 'preparing', 'on_the_way', 'done']
    : ['received', 'preparing', 'ready', 'done'];
}

/** Where the order is on its road (a delivery that is ready but not out yet still cooks for the customer). */
export function stepIndex(order: Pick<MenuTracking, 'mode' | 'step'>): number {
  const step = order.mode === 'delivery' && order.step === 'ready' ? 'preparing' : order.step;
  return stepsFor(order.mode).indexOf(step);
}

export async function loadMenuPage(
  locale: Locale,
  slug: string,
  signal?: AbortSignal,
): Promise<MenuPage> {
  const page = await fetchOne<MenuPage>(
    `/public/menu/${encodeURIComponent(slug)}`,
    opts(locale, signal),
  );
  // Every choice the page shows can be ordered.
  return {
    ...page,
    items: page.items.map((i) => ({
      ...i,
      groups: i.groups.map((g) => ({
        ...g,
        choices: g.choices.map((c) => ({ ...c, available: true })),
      })),
    })),
  };
}

export interface MenuCartLine {
  readonly key: string;
  readonly item: MenuPageItem;
  readonly sizeId: string | null;
  readonly optionIds: readonly string[];
  readonly choiceIds: readonly string[];
  readonly quantity: number;
  readonly notes: string;
}

export function lineKeyOf(
  line: Pick<MenuCartLine, 'sizeId' | 'optionIds' | 'choiceIds' | 'notes'> & {
    readonly itemId: string;
  },
): string {
  return [
    line.itemId,
    line.sizeId ?? '',
    [...line.optionIds].sort().join(','),
    [...line.choiceIds].sort().join(','),
    line.notes.trim(),
  ].join('|');
}

/** One of an item as chosen, in minor units. */
export function unitMinor(
  item: MenuPageItem,
  sizeId: string | null,
  optionIds: readonly string[],
  choiceIds: readonly string[],
): bigint {
  const size = item.sizes.find((s) => s.id === sizeId);
  const base = toMinor(size ? size.price : item.price);
  return (
    item.options
      .filter((o) => optionIds.includes(o.id))
      .reduce((s, o) => s + toMinor(o.price), base) + choicesMinor(item.groups, choiceIds)
  );
}

/** "from 85" on a card: the lowest size, or the item's price. */
export function fromPrice(item: MenuPageItem): string {
  if (item.sizes.length === 0) return item.price;
  return item.sizes.reduce(
    (low, s) => (toMinor(s.price) < toMinor(low) ? s.price : low),
    item.sizes[0]?.price ?? item.price,
  );
}

/** Add a line, or more of the same line. */
export function addLine(cart: readonly MenuCartLine[], line: MenuCartLine): MenuCartLine[] {
  const same = cart.find((l) => l.key === line.key);
  if (!same) return [...cart, line];
  return cart.map((l) =>
    l.key === line.key ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) } : l,
  );
}

export function bumpLine(cart: readonly MenuCartLine[], key: string, by: 1 | -1): MenuCartLine[] {
  return cart
    .map((l) => (l.key === key ? { ...l, quantity: Math.min(99, l.quantity + by) } : l))
    .filter((l) => l.quantity > 0);
}

export interface MenuCartTotals {
  readonly subtotal: string;
  readonly tax: string;
  readonly fee: string;
  readonly total: string;
  /** How much more the basket needs to reach the smallest order; "0.00" when it does. */
  readonly short: string;
}

/** The same sums as the server: VAT on the food (or inside it), the fee on top for delivery. */
export function menuTotals(
  cart: readonly MenuCartLine[],
  page: Pick<MenuPage, 'tax_rate' | 'prices_include_tax' | 'delivery_fee' | 'min_order'>,
  mode: MenuMode,
  zone: { readonly fee: string; readonly min_order: string } | null = null,
): MenuCartTotals {
  const lines = cart.map(
    (l) => unitMinor(l.item, l.sizeId, l.optionIds, l.choiceIds) * BigInt(l.quantity),
  );
  const food = cartTotals({
    lines,
    discount: '0',
    type: mode === 'delivery' ? 'delivery' : 'takeaway',
    taxRate: page.tax_rate,
    serviceRate: '0',
    pricesIncludeTax: page.prices_include_tax,
  });
  const area = mode === 'delivery' ? zone : null;
  const fee = mode === 'delivery' ? toMinor(area?.fee ?? page.delivery_fee) : 0n;
  const subtotal = toMinor(food.subtotal);
  const min = toMinor(area?.min_order ?? page.min_order);
  return {
    subtotal: food.subtotal,
    tax: food.tax,
    fee: fromMinor(fee),
    total: fromMinor(toMinor(food.total) + fee),
    short: fromMinor(subtotal < min ? min - subtotal : 0n),
  };
}

export interface MenuOrderInput {
  readonly client_key: string;
  readonly name: string;
  readonly phone: string;
  readonly mode: MenuMode;
  readonly address?: string;
  readonly zone_id?: string;
  readonly note?: string;
  readonly payment: DoorPay;
  readonly items: readonly {
    readonly menu_item_id: string;
    readonly size_id?: string;
    readonly option_ids?: readonly string[];
    readonly choice_ids?: readonly string[];
    readonly quantity: number;
    readonly notes?: string;
  }[];
}

export function cartToItems(cart: readonly MenuCartLine[]): MenuOrderInput['items'] {
  return cart.map((l) => ({
    menu_item_id: l.item.id,
    ...(l.sizeId ? { size_id: l.sizeId } : {}),
    ...(l.optionIds.length ? { option_ids: l.optionIds } : {}),
    ...(l.choiceIds.length ? { choice_ids: l.choiceIds } : {}),
    quantity: l.quantity,
    ...(l.notes.trim() ? { notes: l.notes.trim() } : {}),
  }));
}

export function placeMenuOrder(
  locale: Locale,
  slug: string,
  body: MenuOrderInput,
): Promise<MenuTracking> {
  return fetchOne<MenuTracking>(`/public/menu/${encodeURIComponent(slug)}/orders`, {
    locale,
    method: 'POST',
    body,
  });
}

export function trackMenuOrder(
  locale: Locale,
  slug: string,
  id: string,
  signal?: AbortSignal,
): Promise<MenuTracking> {
  return fetchOne<MenuTracking>(
    `/public/menu/${encodeURIComponent(slug)}/orders/${encodeURIComponent(id)}`,
    opts(locale, signal),
  );
}

// --- The restaurant: page settings (owner) -------------------------------------------

export interface MenuOnlineSettings {
  readonly branch: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly slug: string | null;
  readonly delivery: boolean;
  readonly pickup: boolean;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
}

export function loadMenuOnlineSettings(
  locale: Locale,
  signal?: AbortSignal,
): Promise<MenuOnlineSettings[]> {
  return fetchOne<MenuOnlineSettings[]>('/restaurant/online/settings', opts(locale, signal));
}

export function saveMenuOnlineSettings(
  locale: Locale,
  branchId: string,
  body: {
    readonly enabled: boolean;
    readonly delivery: boolean;
    readonly pickup: boolean;
    readonly delivery_fee: string;
    readonly min_order: string;
    readonly note: string | null;
  },
): Promise<MenuOnlineSettings[]> {
  return fetchOne<MenuOnlineSettings[]>(`/restaurant/online/settings/${branchId}`, {
    locale,
    method: 'PUT',
    body,
  });
}

// --- The restaurant: the delivery screen ---------------------------------------------

/** Online and delivery fields of an order (older API: absent). */
export interface DeliveryFields {
  readonly pay_on?: DoorPay | null;
  readonly rider?: { readonly id: string; readonly name: string } | null;
  readonly out_at?: string | null;
  readonly paid_by?: DoorPay | null;
}
export type DeliveryOrder = Order & DeliveryFields;

export interface Rider {
  readonly id: string;
  readonly name: string;
  /** Orders out on the road now. */
  readonly out: number;
}

/** Which column of the delivery screen an order sits in. */
export type DeliveryColumn = 'kitchen' | 'waiting' | 'road' | 'cash';

export function columnOf(order: DeliveryOrder): DeliveryColumn {
  if (order.status === 'delivered') return 'cash';
  if (order.status === 'ready') return order.out_at ? 'road' : 'waiting';
  return 'kitchen';
}

export function listDeliveries(
  locale: Locale,
  view: 'delivery' | 'rides',
  branchId: string | null,
  signal?: AbortSignal,
): Promise<DeliveryOrder[]> {
  return fetchOne<DeliveryOrder[]>('/restaurant/orders', {
    ...opts(locale, signal),
    query: { view, ...(branchId ? { branch_id: branchId } : {}) },
  });
}

export function loadRiders(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<Rider[]> {
  return fetchOne<Rider[]>('/restaurant/riders', {
    ...opts(locale, signal),
    query: branchId ? { branch_id: branchId } : {},
  });
}

export function assignRider(locale: Locale, id: string, riderId: string): Promise<DeliveryOrder> {
  return fetchOne<DeliveryOrder>(`/restaurant/orders/${id}/rider`, {
    locale,
    method: 'POST',
    body: { rider_id: riderId },
  });
}

export function roadStep(locale: Locale, id: string, step: 'out' | 'back'): Promise<DeliveryOrder> {
  return fetchOne<DeliveryOrder>(`/restaurant/orders/${id}/${step}`, { locale, method: 'POST' });
}

export function deliveredAtDoor(
  locale: Locale,
  id: string,
  paidBy: DoorPay,
): Promise<DeliveryOrder> {
  return fetchOne<DeliveryOrder>(`/restaurant/orders/${id}/delivered-at-door`, {
    locale,
    method: 'POST',
    body: { paid_by: paidBy },
  });
}

export interface RiderCash {
  readonly rider: { readonly id: string; readonly name: string };
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly due: string;
    readonly paid_by: DoorPay;
  }[];
  readonly expected_cash: string;
  readonly card_total: string;
}

export interface RiderSettled extends RiderCash {
  readonly id: string;
  readonly counted_cash: string;
  readonly difference: string;
}

export function riderCash(
  locale: Locale,
  riderId: string,
  signal?: AbortSignal,
): Promise<RiderCash> {
  return fetchOne<RiderCash>('/restaurant/deliveries/settlement', {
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
): Promise<RiderSettled> {
  return fetchOne<RiderSettled>('/restaurant/deliveries/settlements', {
    locale,
    method: 'POST',
    body,
  });
}

/** Counted minus expected, for the till's "short by / over by" line. */
export function cashDifference(counted: string, expected: string): bigint {
  return toMinor(counted) - toMinor(expected);
}
