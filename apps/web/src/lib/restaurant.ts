/**
 * 1to1OS Business — Restaurants & Cafés: the shapes the /restaurant API
 * returns, the calls the screens make, and the cart's price preview.
 *
 * Every permission shown here is checked again by the API; the screen only
 * decides what to draw. The cart's totals are a preview: the server prices
 * every confirmed order again from the menu, and its totals are what count.
 */

import type { Locale } from '@ufuq/i18n';

import { apiUrl, fetchOne, uploadForm } from './api-client';

export const RESTAURANT_ROLES = [
  'cashier',
  'supervisor',
  'waiter',
  'kitchen',
  'barista',
  'delivery',
] as const;
export type RestaurantRole = (typeof RESTAURANT_ROLES)[number];
/** A team member's role in either kind of business. */
export type StaffRole = RestaurantRole | 'branch_manager' | 'buyer' | 'picker';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';
export type OrderStatus =
  | 'new'
  | 'preparing'
  | 'ready'
  | 'served'
  | 'picked_up'
  | 'delivered'
  | 'cancelled';

export type RestaurantAction =
  | 'menu.view'
  | 'orders.create'
  | 'orders.view'
  | 'orders.cancel'
  | 'orders.prices'
  | 'kitchen.view'
  | 'kitchen.update'
  | 'waiter.view'
  | 'serve'
  | 'pickup'
  | 'deliver'
  | 'tables.view'
  | 'waiter.assign'
  | 'tables.move'
  | 'discounts.approve'
  | 'payments.take'
  | 'payments.refund'
  | 'shifts.use'
  | 'stock.waste'
  | 'stock.batch'
  | 'stock.count'
  | 'delivery.manage'
  | 'delivery.ride';

export interface BranchRef {
  readonly id: string;
  readonly name: string;
}

export interface WorkBranch extends BranchRef {
  readonly tax_rate: string;
  readonly service_rate: string;
  /** For the printed receipt. Older API: absent. */
  readonly address?: string | null;
  readonly phone?: string | null;
}

/** Who may approve at a till by PIN; no branch: the owner. */
export interface Approver {
  readonly user_id: string;
  readonly name: string;
  readonly branch_id: string | null;
}

export interface Approval {
  readonly user_id: string;
  readonly pin: string;
}

export interface RestaurantMe {
  readonly enabled: boolean;
  readonly owner: boolean;
  readonly employee_id: string | null;
  readonly role: RestaurantRole | null;
  readonly branch: WorkBranch | null;
  readonly branches: readonly WorkBranch[];
  readonly actions: readonly RestaurantAction[];
  readonly currency: string;
  readonly time_zone: string;
  /** The cafe setting: counter first, VAT inside menu prices, tips. Older API: absent. */
  readonly cafe?: CafeSettings;
  /** A barista's or cook's own station. */
  readonly station?: BranchRef | null;
  readonly stations?: readonly BranchRef[];
  /** The printed receipt's heading. Older API: absent, like the two below. */
  readonly receipt?: { readonly company: string; readonly tax_number: string | null };
  readonly approvers?: readonly Approver[];
  readonly has_pin?: boolean;
}

export interface CafeSettings {
  readonly counter_first: boolean;
  readonly prices_include_tax: boolean;
  readonly tips: boolean;
  /** Percent of the subtotal a cashier may take off alone; null or absent: no limit. */
  readonly discount_limit?: string | null;
}

export interface Branch extends BranchRef {
  readonly address: string | null;
  readonly phone: string | null;
  readonly tax_rate: string;
  readonly service_rate: string;
  readonly archived: boolean;
  /** Phase R2: the warehouse this branch's kitchen draws ingredients from. */
  readonly warehouse_id: string | null;
  readonly staff_count: number;
  readonly table_count: number;
}

export interface StaffMember {
  readonly employee_id: string;
  readonly name: string;
  readonly employee_code: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly employee_status: string;
  readonly has_login: boolean;
  readonly restaurant: {
    readonly branch: BranchRef;
    readonly role: StaffRole;
    readonly job_title: string | null;
    readonly working_days: readonly number[];
    readonly shift_start: string | null;
    readonly shift_end: string | null;
    readonly break_minutes: number;
    readonly weekly_minutes: number;
    readonly active: boolean;
    readonly station?: BranchRef | null;
  } | null;
}

export interface PersonRef {
  readonly id: string;
  readonly name: string;
}

export interface Table {
  readonly id: string;
  readonly branch_id: string;
  readonly label: string;
  readonly seats: number;
  readonly default_waiter: PersonRef | null;
  readonly archived: boolean;
  readonly occupied_by: {
    readonly id: string;
    readonly number: number;
    readonly status: OrderStatus;
  } | null;
  /** Booked for now or the next hours. Older API: absent. */
  readonly reserved?: {
    readonly id: string;
    readonly name: string;
    readonly guests: number;
    readonly starts_at: string;
  } | null;
}

export interface MenuCategory {
  readonly id: string;
  readonly name: string;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly item_count: number;
  /** The cafe: where its items are made; null: every station. */
  readonly station_id?: string | null;
}

/** The cafe: a choice group as the till uses it. */
export interface MenuGroup {
  readonly id: string;
  readonly name: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly available: boolean;
    /** A combo's part: the dish it stands for. */
    readonly menu_item_id?: string | null;
  }[];
}

export interface MenuSize {
  readonly id: string;
  readonly name: string;
  readonly price: string;
}

export interface MenuOption {
  readonly id: string;
  readonly kind: 'extra' | 'customization';
  readonly name: string;
  readonly price: string;
}

export interface MenuItem {
  readonly id: string;
  readonly category_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly price: string;
  /** The timed offer it gets now. Older API: absent. */
  readonly offer?: { readonly name: string; readonly percent: string } | null;
  /** At the till, once the offer is taken off `price`. */
  readonly full_price?: string;
  readonly available: boolean;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly image_version: number | null;
  readonly sizes: readonly MenuSize[];
  readonly options: readonly MenuOption[];
  /** The cafe's choice groups. Older API: absent. */
  readonly groups?: readonly MenuGroup[];
  readonly ingredients?: string | null;
  readonly recipe?: string | null;
  readonly prep_instructions?: string | null;
  readonly eta_item_code?: string | null;
}

export interface Menu {
  readonly categories: readonly MenuCategory[];
  readonly items: readonly MenuItem[];
  readonly can_manage: boolean;
  /** Minutes until an offer starts or ends. Older API: absent. */
  readonly offers_change_in?: number | null;
}

export interface OrderLine {
  readonly id: string;
  readonly menu_item_id: string | null;
  readonly name: string;
  readonly size_name: string | null;
  readonly quantity: number;
  readonly options: readonly {
    readonly kind: 'extra' | 'customization' | 'choice';
    readonly name: string;
    /** A choice's group (Milk, Syrup). */
    readonly group?: string;
    /** A combo's dish: the kitchen has a line of its own for it. */
    readonly dish?: true;
    readonly price?: string;
  }[];
  readonly notes: string | null;
  readonly image_version: number | null;
  /** The cafe: the station that makes it, and when it was made. Older API: absent. */
  readonly station?: BranchRef | null;
  readonly made_at?: string | null;
  /** How the kitchen makes it, from the menu. Older API: absent. */
  readonly prep?: string | null;
  /** How many of them payments already covered, when split by item. */
  readonly paid_quantity?: number;
  /** The menu category the item sits in; null when the item was removed. Older API: absent. */
  readonly category?: {
    readonly id: string;
    readonly name: string;
    readonly sort_order: number;
  } | null;
  /** A combo's part: the line that sold it. Older API: absent. */
  readonly combo_of?: string | null;
  readonly unit_price?: string;
  readonly line_total?: string;
  readonly offer?: string;
  readonly full_price?: string;
}

export interface Order {
  readonly id: string;
  readonly branch: BranchRef;
  readonly number: number;
  readonly type: OrderType;
  readonly status: OrderStatus;
  readonly table: { readonly id: string; readonly label: string } | null;
  readonly waiter: PersonRef | null;
  readonly customer_name: string | null;
  readonly customer_phone: string | null;
  readonly customer?: { readonly id: string; readonly name: string; readonly phone: string } | null;
  readonly delivery_address: string | null;
  readonly notes: string | null;
  /** Where it came from. Older API: absent. */
  readonly channel?: 'pos' | 'online' | 'app';
  readonly zone?: { readonly id: string; readonly name: string } | null;
  readonly app?: {
    readonly id: string;
    readonly name: string;
    readonly reference: string | null;
  } | null;
  /** Kept on this device until there is a connection: what the paper calls it. */
  readonly offline_label?: string;
  readonly items: readonly OrderLine[];
  readonly created_by: string;
  readonly created_at: string;
  readonly preparing_at: string | null;
  readonly ready_at: string | null;
  readonly fulfilled_at: string | null;
  readonly cancelled_at: string | null;
  readonly cancel_reason: string | null;
  /** Closed because its lines joined this order's bill. Older API: absent. */
  readonly merged_into?: { readonly id: string; readonly number: number } | null;
  readonly e_receipt?: { readonly uuid: string; readonly status: string } | null;
  readonly totals?: {
    readonly subtotal: string;
    readonly discount: string;
    readonly discount_reason?: string | null;
    readonly delivery_fee?: string;
    /** Phase 3: the stamp card's free item, part of the discount. */
    readonly reward?: string;
    readonly service: string;
    readonly tax: string;
    readonly total: string;
    readonly tax_rate: string;
    readonly service_rate: string;
    /** Phase R2: ingredient cost when sold; null when no line had a recipe. */
    readonly cost?: string | null;
    /** Owner only: what the delivery app keeps. */
    readonly app_commission?: string;
  };
  /** Phase R3; absent for kitchen staff. */
  readonly payment?: OrderPayment;
  readonly history?: readonly {
    readonly from: OrderStatus | null;
    readonly to: OrderStatus;
    readonly at: string;
    readonly by: string;
    readonly note: string | null;
  }[];
}

export type OrderView =
  | 'active'
  | 'kitchen'
  | 'waiter'
  | 'pickup'
  | 'history'
  | 'delivery'
  | 'rides';

export interface OrderEvent {
  readonly kind: 'created' | 'status' | 'updated';
  readonly branch_id: string;
  readonly order_id: string;
  readonly number: number;
  readonly type: OrderType;
  readonly status: OrderStatus;
  readonly waiter_id: string | null;
  readonly at: string;
}

export const FULFILMENT: Readonly<Record<OrderType, 'served' | 'picked_up' | 'delivered'>> = {
  dine_in: 'served',
  takeaway: 'picked_up',
  delivery: 'delivered',
};

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

function branchQuery(branchId: string | null): Record<string, string> {
  return branchId ? { branch_id: branchId } : {};
}

// --- Me, branches, team, tables -----------------------------------------------

export function loadRestaurantMe(locale: Locale, signal?: AbortSignal): Promise<RestaurantMe> {
  return fetchOne<RestaurantMe>('/restaurant/me', opts(locale, signal));
}

export function loadBranches(locale: Locale, signal?: AbortSignal): Promise<Branch[]> {
  return fetchOne<Branch[]>('/restaurant/branches', opts(locale, signal));
}

export interface BranchInput {
  readonly name?: string;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly tax_rate?: string;
  readonly service_rate?: string;
  readonly archived?: boolean;
  readonly warehouse_id?: string | null;
}

export function saveBranch(
  locale: Locale,
  id: string | null,
  body: BranchInput,
): Promise<Branch[]> {
  return fetchOne<Branch[]>(id ? `/restaurant/branches/${id}` : '/restaurant/branches', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

export function loadStaff(locale: Locale, signal?: AbortSignal): Promise<StaffMember[]> {
  return fetchOne<StaffMember[]>('/restaurant/staff', opts(locale, signal));
}

export interface StaffInput {
  readonly branch_id: string;
  readonly role: StaffRole;
  readonly job_title: string | null;
  readonly working_days: readonly number[];
  readonly shift_start: string | null;
  readonly shift_end: string | null;
  readonly break_minutes: number;
  readonly active: boolean;
  readonly station_id?: string | null;
}

export function saveStaff(
  locale: Locale,
  employeeId: string,
  body: StaffInput,
): Promise<StaffMember[]> {
  return fetchOne<StaffMember[]>(`/restaurant/staff/${employeeId}`, {
    locale,
    method: 'PUT',
    body,
  });
}

export function removeStaff(locale: Locale, employeeId: string): Promise<StaffMember[]> {
  return fetchOne<StaffMember[]>(`/restaurant/staff/${employeeId}`, { locale, method: 'DELETE' });
}

export function loadWaiters(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<PersonRef[]> {
  return fetchOne<PersonRef[]>('/restaurant/waiters', {
    ...opts(locale, signal),
    query: branchQuery(branchId),
  });
}

export function loadTables(
  locale: Locale,
  branchId: string | null,
  archived = false,
  signal?: AbortSignal,
): Promise<Table[]> {
  return fetchOne<Table[]>('/restaurant/tables', {
    ...opts(locale, signal),
    query: { ...branchQuery(branchId), ...(archived ? { archived: 'true' } : {}) },
  });
}

export interface TableInput {
  readonly branch_id?: string;
  readonly label?: string;
  readonly seats?: number;
  readonly default_waiter_id?: string | null;
  readonly archived?: boolean;
}

export function saveTable(locale: Locale, id: string | null, body: TableInput): Promise<Table[]> {
  return fetchOne<Table[]>(id ? `/restaurant/tables/${id}` : '/restaurant/tables', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

// --- Menu ---------------------------------------------------------------------

export function loadMenu(locale: Locale, archived = false, signal?: AbortSignal): Promise<Menu> {
  return fetchOne<Menu>('/restaurant/menu', {
    ...opts(locale, signal),
    query: archived ? { archived: 'true' } : {},
  });
}

export function saveCategory(
  locale: Locale,
  id: string | null,
  body: {
    readonly name?: string;
    readonly sort_order?: number;
    readonly archived?: boolean;
    readonly station_id?: string | null;
  },
): Promise<Menu> {
  return fetchOne<Menu>(id ? `/restaurant/menu/categories/${id}` : '/restaurant/menu/categories', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

export interface ItemInput {
  readonly category_id?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly price?: string;
  readonly ingredients?: string | null;
  readonly recipe?: string | null;
  readonly prep_instructions?: string | null;
  readonly eta_item_code?: string | null;
  readonly available?: boolean;
  readonly archived?: boolean;
  readonly sizes?: readonly { readonly name: string; readonly price: string }[];
  readonly options?: readonly {
    readonly kind: 'extra' | 'customization';
    readonly name: string;
    readonly price: string;
  }[];
}

export function saveItem(locale: Locale, id: string | null, body: ItemInput): Promise<MenuItem> {
  return fetchOne<MenuItem>(id ? `/restaurant/menu/items/${id}` : '/restaurant/menu/items', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

// --- Recipes (phase R2) -----------------------------------------------------

export interface RecipeLine {
  readonly id: string;
  /** Null: the item's recipe; else that size's own. */
  readonly size_id: string | null;
  readonly product: {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly sku: string;
    readonly unit: string;
  };
  readonly quantity: string;
  readonly unit_cost: string;
  readonly cost: string;
}

export interface RecipeCost {
  readonly size_id: string | null;
  readonly size_name: string | null;
  readonly price: string;
  readonly cost: string | null;
  readonly margin_percent: string | null;
}

export interface Recipe {
  readonly item_id: string;
  readonly lines: readonly RecipeLine[];
  readonly costs: readonly RecipeCost[];
}

export interface RecipeLineInput {
  readonly product_id: string;
  readonly size_id: string | null;
  readonly quantity: string;
}

export function loadRecipe(locale: Locale, itemId: string, signal?: AbortSignal): Promise<Recipe> {
  return fetchOne<Recipe>(`/restaurant/menu/items/${itemId}/recipe`, opts(locale, signal));
}

export function saveRecipe(
  locale: Locale,
  itemId: string,
  lines: readonly RecipeLineInput[],
): Promise<Recipe> {
  return fetchOne<Recipe>(`/restaurant/menu/items/${itemId}/recipe`, {
    locale,
    method: 'PUT',
    body: { lines },
  });
}

/** A recipe quantity: up to twelve digits and three decimals, more than zero. */
export function isRecipeQuantity(value: string): boolean {
  const v = value.trim();
  return /^\d{1,12}(\.\d{1,3})?$/.test(v) && /[1-9]/.test(v);
}

export function uploadItemImage(locale: Locale, id: string, image: Blob): Promise<MenuItem> {
  const form = new FormData();
  form.append('image', image, image.type === 'image/png' ? 'photo.png' : 'photo.jpg');
  return uploadForm<MenuItem>(`/restaurant/menu/items/${id}/image`, form, { locale });
}

export function removeItemImage(locale: Locale, id: string): Promise<MenuItem> {
  return fetchOne<MenuItem>(`/restaurant/menu/items/${id}/image`, { locale, method: 'DELETE' });
}

/** The photo's address; the version in it changes whenever the photo does, so caching is safe. */
export function itemImageUrl(id: string, version: number): string {
  return apiUrl(`/restaurant/menu/items/${id}/image`, { v: String(version) });
}

// --- Orders -------------------------------------------------------------------

export interface OrderLineInput {
  readonly menu_item_id: string;
  readonly size_id?: string;
  readonly option_ids?: readonly string[];
  readonly choice_ids?: readonly string[];
  readonly quantity: number;
  readonly notes?: string | null;
}

export interface OrderInput {
  readonly client_key: string;
  readonly branch_id?: string;
  readonly type: OrderType;
  readonly table_id?: string;
  readonly waiter_id?: string | null;
  readonly customer_name?: string | null;
  readonly customer_phone?: string | null;
  readonly delivery_address?: string | null;
  readonly zone_id?: string;
  readonly app_id?: string;
  readonly app_reference?: string;
  readonly taken_at?: string;
  readonly notes?: string | null;
  readonly discount?: string;
  readonly discount_reason_id?: string;
  readonly discount_note?: string;
  readonly approval?: Approval;
  /** Phase 3: the customer from the company's list, and the line a full stamp card gives free. */
  readonly customer_id?: string;
  readonly redeem_line?: number;
  readonly items: readonly OrderLineInput[];
  /** The cafe: paid at the counter in the same step; together they make the total. */
  readonly payments?: readonly {
    readonly method_id: string;
    readonly amount: string;
    readonly tip?: string;
  }[];
}

export function createOrder(locale: Locale, body: OrderInput): Promise<Order> {
  return fetchOne<Order>('/restaurant/orders', { locale, method: 'POST', body });
}

export function listOrders(
  locale: Locale,
  view: OrderView,
  branchId: string | null,
  signal?: AbortSignal,
  stationId?: string | null,
): Promise<Order[]> {
  return fetchOne<Order[]>('/restaurant/orders', {
    ...opts(locale, signal),
    query: { view, ...branchQuery(branchId), ...(stationId ? { station_id: stationId } : {}) },
  });
}

export function loadOrder(locale: Locale, id: string, signal?: AbortSignal): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}`, opts(locale, signal));
}

export function setOrderStatus(
  locale: Locale,
  id: string,
  status: Exclude<OrderStatus, 'cancelled'>,
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/status`, {
    locale,
    method: 'POST',
    body: { status },
  });
}

/** A free-text reason, or one from the company's list (with an optional note). */
export function cancelOrder(
  locale: Locale,
  id: string,
  reason: { readonly reason?: string; readonly reason_id?: string },
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/cancel`, {
    locale,
    method: 'POST',
    body: reason,
  });
}

export function moveOrder(locale: Locale, id: string, tableId: string): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/table`, {
    locale,
    method: 'PATCH',
    body: { table_id: tableId },
  });
}

/** `sourceId`'s lines join order `id`; the other order closes. */
export function mergeOrders(locale: Locale, id: string, sourceId: string): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/merge`, {
    locale,
    method: 'POST',
    body: { order_id: sourceId },
  });
}

/** Guests are at the table: cooking, ready, or served and still to pay. */
export function isSeated(order: Order): boolean {
  if (order.type !== 'dine_in' || order.status === 'cancelled') return false;
  const due = order.payment ? toMinor(order.payment.due) > 0n : false;
  return order.status === 'served' ? due : true;
}

/** Whether `other` may join `order`'s bill, as the server will decide it. */
export function canJoin(order: Order, other: Order): boolean {
  if (order.id === other.id || !isSeated(order) || !isSeated(other)) return false;
  if ([order, other].some((o) => (o.payment?.lines.length ?? 0) > 0)) return false;
  if ([order, other].some((o) => toMinor(o.totals?.reward ?? '0') > 0n)) return false;
  const cooking = (o: Order): boolean => o.status === 'new' || o.status === 'preparing';
  return cooking(order) === cooking(other);
}

/** What was sold: a combo's parts are only something to make. */
export function soldLines<T extends { readonly combo_of?: string | null }>(order: {
  readonly items: readonly T[];
}): readonly T[] {
  return order.items.filter((line) => !line.combo_of);
}

/** "in Lunch combo": the name of the combo a part belongs to. */
export function comboName(
  order: { readonly items: readonly OrderLine[] },
  line: OrderLine,
): string | null {
  return line.combo_of ? (order.items.find((l) => l.id === line.combo_of)?.name ?? null) : null;
}

/** An order's lines by the station that makes them, in the order they were taken. */
export function stationTickets(
  lines: readonly OrderLine[],
): { readonly station: BranchRef | null; readonly lines: readonly OrderLine[] }[] {
  const tickets = new Map<string, { station: BranchRef | null; lines: OrderLine[] }>();
  for (const line of lines) {
    const key = line.station?.id ?? '';
    const ticket = tickets.get(key) ?? { station: line.station ?? null, lines: [] };
    ticket.lines.push(line);
    tickets.set(key, ticket);
  }
  return [...tickets.values()];
}

/**
 * What the picked items cost: their share of the whole total, so discount,
 * service and VAT are shared in proportion; the last items take all that is
 * due. The same sum as the server's, which refuses any other amount.
 */
export function itemsShare(order: Order, picked: ReadonlyMap<string, number>): bigint {
  const due = toMinor(order.payment?.due ?? '0');
  const left = soldLines(order).map((line) => ({
    line,
    left: line.quantity - (line.paid_quantity ?? 0),
    take: picked.get(line.id) ?? 0,
  }));
  if (left.every((l) => l.take === 0)) return 0n;
  if (left.every((l) => l.take === l.left)) return due;
  let gross = 0n;
  let subtotal = 0n;
  for (const { line, take } of left) {
    const total = toMinor(line.line_total ?? '0');
    subtotal += total;
    gross += (total / BigInt(line.quantity)) * BigInt(take);
  }
  if (subtotal === 0n) return due;
  const total = toMinor(order.totals?.total ?? '0');
  const share = (total * gross * 2n + subtotal) / (subtotal * 2n);
  return share > due ? due : share;
}

/** A supervisor or the owner sets the PIN they approve discounts with. */
export function setApprovalPin(
  locale: Locale,
  body: { readonly pin: string; readonly password: string },
): Promise<{ readonly has_pin: true }> {
  return fetchOne<{ has_pin: true }>('/restaurant/pin', { locale, method: 'PUT', body });
}

// --- Payments, shifts and reasons (phase R3) -------------------------------

export type PaymentKind = 'cash' | 'card' | 'other';
export type PaymentStatus = 'unpaid' | 'partial' | 'paid' | 'partially_refunded' | 'refunded';
export type ReasonKind = 'cancel' | 'refund' | 'discount';

export interface OrderPayment {
  readonly status: PaymentStatus;
  readonly paid: string;
  readonly refunded: string;
  readonly due: string;
  readonly lines: readonly {
    readonly id: string;
    readonly type: 'payment' | 'refund';
    readonly method_id: string;
    readonly method: string;
    readonly kind: PaymentKind;
    /** Negative for a refund. */
    readonly amount: string;
    /** The cafe's tip on top. Older API: absent. */
    readonly tip?: string;
    readonly reason: string | null;
    readonly at: string;
  }[];
}

export interface PaymentMethod {
  readonly id: string;
  readonly name: string;
  readonly kind: PaymentKind;
  readonly active: boolean;
}

export interface Reason {
  readonly id: string;
  readonly kind: ReasonKind;
  readonly name: string;
  readonly active: boolean;
}

export interface Shift {
  readonly id: string;
  readonly branch: BranchRef;
  readonly user: { readonly id: string; readonly name: string };
  readonly opened_at: string;
  readonly opening_cash: string;
  readonly closed_at: string | null;
  readonly expected_cash: string;
  readonly counted_cash: string | null;
  readonly difference: string | null;
  readonly close_note: string | null;
  readonly totals: {
    readonly payments: string;
    readonly refunds: string;
    readonly net: string;
    readonly orders: number;
    /** The cafe's tips; cash tips are in the drawer. Older API: absent. */
    readonly tips?: string;
    readonly cash_tips?: string;
  };
  readonly by_method: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly paid: string;
    readonly refunded: string;
    readonly net: string;
  }[];
}

export function loadPaymentMethods(
  locale: Locale,
  signal?: AbortSignal,
): Promise<readonly PaymentMethod[]> {
  return fetchOne<PaymentMethod[]>('/restaurant/payment-methods', opts(locale, signal));
}

export function savePaymentMethod(
  locale: Locale,
  id: string | null,
  body: { readonly name?: string; readonly kind?: PaymentKind; readonly active?: boolean },
): Promise<readonly PaymentMethod[]> {
  return fetchOne<PaymentMethod[]>(
    id ? `/restaurant/payment-methods/${id}` : '/restaurant/payment-methods',
    { locale, method: id ? 'PATCH' : 'POST', body },
  );
}

export function loadReasons(
  locale: Locale,
  kind?: ReasonKind,
  signal?: AbortSignal,
): Promise<readonly Reason[]> {
  return fetchOne<Reason[]>('/restaurant/reasons', {
    ...opts(locale, signal),
    ...(kind ? { query: { kind } } : {}),
  });
}

export function saveReason(
  locale: Locale,
  id: string | null,
  body: { readonly kind?: ReasonKind; readonly name?: string; readonly active?: boolean },
): Promise<readonly Reason[]> {
  return fetchOne<Reason[]>(id ? `/restaurant/reasons/${id}` : '/restaurant/reasons', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

export function loadCurrentShift(locale: Locale, signal?: AbortSignal): Promise<Shift | null> {
  return fetchOne<Shift | null>('/restaurant/shifts/current', opts(locale, signal));
}

export function loadShifts(locale: Locale, signal?: AbortSignal): Promise<readonly Shift[]> {
  return fetchOne<Shift[]>('/restaurant/shifts', opts(locale, signal));
}

export function openShift(
  locale: Locale,
  body: { readonly branch_id?: string; readonly opening_cash: string },
): Promise<Shift> {
  return fetchOne<Shift>('/restaurant/shifts', { locale, method: 'POST', body });
}

export function closeShift(
  locale: Locale,
  id: string,
  body: { readonly counted_cash: string; readonly note?: string | null },
): Promise<Shift> {
  return fetchOne<Shift>(`/restaurant/shifts/${id}/close`, { locale, method: 'POST', body });
}

export function payOrder(
  locale: Locale,
  id: string,
  body: {
    readonly client_key: string;
    readonly method_id: string;
    readonly amount: string;
    /** Splitting by item: what this payment covers; `amount` is their share. */
    readonly items?: readonly { readonly item_id: string; readonly quantity: number }[];
  },
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/payments`, { locale, method: 'POST', body });
}

export function refundOrder(
  locale: Locale,
  id: string,
  body: {
    readonly client_key: string;
    readonly method_id: string;
    readonly amount: string;
    readonly reason_id?: string;
    readonly note?: string;
  },
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/refunds`, { locale, method: 'POST', body });
}

export function setOrderWaiter(
  locale: Locale,
  id: string,
  waiterId: string | null,
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${id}/waiter`, {
    locale,
    method: 'PATCH',
    body: { waiter_id: waiterId },
  });
}

export function streamUrl(branchId: string | null): string {
  return apiUrl('/restaurant/stream', branchQuery(branchId));
}

/** A fresh key for one tap of "Confirm" (the server returns the first order for a repeat). */
export function newClientKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// --- Cart price preview (minor units as bigint — never a float) -------------------

const MONEY = /^\d{1,13}(\.\d{1,2})?$/;

export function isMoney(value: string): boolean {
  return MONEY.test(value.trim());
}

/** "12.5" → 1250n. Anything that is not a money string is 0. */
export function toMinor(value: string): bigint {
  const trimmed = value.trim();
  if (!MONEY.test(trimmed)) return 0n;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** 1250n → "12.50" */
export function fromMinor(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${fraction}`;
}

/** amount × rate% rounded half away from zero, as the server does. */
export function percentMinor(amount: bigint, rate: string): bigint {
  const product = amount * toMinor(rate); // scale 4, ×100 for the percent
  const divisor = 10000n;
  const quotient = product / divisor;
  const remainder = product % divisor;
  return remainder * 2n >= divisor ? quotient + 1n : quotient;
}

export interface CartTotals {
  readonly subtotal: string;
  readonly discount: string;
  readonly service: string;
  readonly tax: string;
  readonly total: string;
  readonly discountTooLarge: boolean;
}

export function cartTotals(input: {
  readonly lines: readonly bigint[];
  readonly discount: string;
  readonly type: OrderType;
  readonly taxRate: string;
  readonly serviceRate: string;
  /** The cafe setting: menu prices already include VAT. */
  readonly pricesIncludeTax?: boolean;
}): CartTotals {
  const subtotal = input.lines.reduce((sum, line) => sum + line, 0n);
  const discount = toMinor(input.discount || '0');
  const discountTooLarge = discount > subtotal;
  const net = discountTooLarge ? subtotal : subtotal - discount;
  const service = input.type === 'dine_in' ? percentMinor(net, input.serviceRate) : 0n;
  if (input.pricesIncludeTax) {
    const total = net + service;
    return {
      subtotal: fromMinor(subtotal),
      discount: fromMinor(discountTooLarge ? 0n : discount),
      service: fromMinor(service),
      tax: fromMinor(taxInsideMinor(total, input.taxRate)),
      total: fromMinor(total),
      discountTooLarge,
    };
  }
  const tax = percentMinor(net + service, input.taxRate);
  return {
    subtotal: fromMinor(subtotal),
    discount: fromMinor(discountTooLarge ? 0n : discount),
    service: fromMinor(service),
    tax: fromMinor(tax),
    total: fromMinor(net + service + tax),
    discountTooLarge,
  };
}

/** The VAT inside an inclusive amount: amount × rate ÷ (100 + rate), half away from zero. */
export function taxInsideMinor(amount: bigint, rate: string): bigint {
  const r = toMinor(rate);
  if (r <= 0n) return 0n;
  const numerator = amount * r;
  const divisor = r + 10000n;
  const quotient = numerator / divisor;
  return (numerator % divisor) * 2n >= divisor ? quotient + 1n : quotient;
}
