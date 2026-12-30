/**
 * 1to1OS Business — Restaurants & Cafés: the pure rules every restaurant
 * route shares — who may do what, how an order moves, and how it is priced.
 * No database here, so each rule is tested on its own.
 */

import { Decimal } from '@ufuq/money';

import { taxInside } from './cafe-rules.js';

export const RESTAURANT_ACTIVITY = 'food';

/**
 * Supermarkets share the restaurant's sales base — branches, the team,
 * payment methods, reasons and cashier shifts — and sell from the till
 * (the supermarket module) instead of the restaurant's order flow.
 */
export const SUPERMARKET_ACTIVITY = 'supermarket';
/**
 * Shops that sell from the supermarket's till: products with barcodes, sold
 * by piece or weight, with the same shifts, returns, buying, customers and
 * promotions. Fresh food (lots, expiry, markdowns) is the supermarket's own.
 */
export const STORE_ACTIVITIES = [SUPERMARKET_ACTIVITY, 'retail', 'clothing', 'perfume'] as const;
export type StoreActivity = (typeof STORE_ACTIVITIES)[number];
export const POS_ACTIVITIES = [RESTAURANT_ACTIVITY, ...STORE_ACTIVITIES] as const;
export type PosActivity = (typeof POS_ACTIVITIES)[number];

export function isStoreActivity(value: string | null | undefined): value is StoreActivity {
  return (STORE_ACTIVITIES as readonly string[]).includes(value ?? '');
}

export function isPosActivity(value: string | null | undefined): value is PosActivity {
  return (POS_ACTIVITIES as readonly string[]).includes(value ?? '');
}

/** The company roles that act as the restaurant owner. */
export const OWNER_ROLES: readonly string[] = ['admin', 'super_admin'];

export const RESTAURANT_ROLES = [
  'cashier',
  'supervisor',
  'waiter',
  'kitchen',
  'barista',
  'delivery',
] as const;
export const SUPERMARKET_ROLES = [
  'cashier',
  'supervisor',
  'branch_manager',
  'buyer',
  // Phase 4: online orders — picked in the branch, delivered by the store's own riders.
  'picker',
  'delivery',
] as const;
/** Every role a team member can hold, in either kind of business. */
export const STAFF_ROLES = [
  'cashier',
  'waiter',
  'kitchen',
  'barista',
  'delivery',
  'supervisor',
  'branch_manager',
  'buyer',
  'picker',
] as const;
export type RestaurantRoleKey = (typeof STAFF_ROLES)[number];

/** The roles the owner may give in this kind of business. */
export function rolesFor(activity: PosActivity): readonly RestaurantRoleKey[] {
  return isStoreActivity(activity) ? SUPERMARKET_ROLES : RESTAURANT_ROLES;
}

export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const ORDER_STATUSES = [
  'new',
  'preparing',
  'ready',
  'served',
  'picked_up',
  'delivered',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Still in the kitchen or waiting to be handed over. */
export const ACTIVE_STATUSES: readonly OrderStatus[] = ['new', 'preparing', 'ready'];

/**
 * What each role may do. The owner holds everything. Kitchen staff never
 * receive prices or totals: their screens are built from a payload without them.
 */
export const ACTIONS = [
  'menu.view',
  'orders.create',
  'orders.view',
  'orders.cancel',
  'orders.prices',
  'kitchen.view',
  'kitchen.update',
  'waiter.view',
  'serve',
  'pickup',
  'deliver',
  'tables.view',
  'waiter.assign',
  // Move an order to another table, or join two tables' orders into one bill.
  'tables.move',
  // Give a discount above the company's limit, and approve one for a cashier (by PIN).
  'discounts.approve',
  // Phase R3: money. A shift is the cashier's own drawer.
  'payments.take',
  'payments.refund',
  'shifts.use',
  // The cafe: stock at the bar and in the kitchen. Counting is the owner's.
  'stock.waste',
  'stock.batch',
  'stock.count',
  // Delivery: give ready orders to riders and take their cash; the rider's own run.
  'delivery.manage',
  'delivery.ride',
] as const;
export type RestaurantAction = (typeof ACTIONS)[number];

const CASHIER_ACTIONS: readonly RestaurantAction[] = [
  'menu.view',
  'orders.create',
  'orders.view',
  'orders.cancel',
  'orders.prices',
  'serve',
  'pickup',
  'deliver',
  'tables.view',
  'tables.move',
  'waiter.assign',
  'payments.take',
  'payments.refund',
  'shifts.use',
  'stock.waste',
  'delivery.manage',
];

export const ROLE_ACTIONS: Readonly<Record<RestaurantRoleKey, readonly RestaurantAction[]>> = {
  cashier: CASHIER_ACTIONS,
  // Works the till like a cashier, and approves what a cashier may not do alone.
  supervisor: [...CASHIER_ACTIONS, 'discounts.approve'],
  waiter: ['waiter.view', 'serve', 'tables.view'],
  kitchen: ['kitchen.view', 'kitchen.update', 'stock.waste', 'stock.batch'],
  // The cafe's bar: drink tickets, waste and batch prep (cold brew, syrups).
  barista: ['kitchen.view', 'kitchen.update', 'stock.waste', 'stock.batch'],
  // The rider: their own run on the delivery screen.
  delivery: ['delivery.ride'],
  // Supermarket roles: they hold no restaurant action (see the supermarket module).
  branch_manager: [],
  picker: [],
  buyer: [],
};

export function roleAllows(role: RestaurantRoleKey, action: RestaurantAction): boolean {
  return ROLE_ACTIONS[role].includes(action);
}

/** The status a kitchen "Done" leads to, and the hand-over that follows it. */
export const FULFILMENT_STATUS: Readonly<Record<OrderType, OrderStatus>> = {
  dine_in: 'served',
  takeaway: 'picked_up',
  delivery: 'delivered',
};

/** The action a transition needs, or null when the move is never allowed. */
export function transitionAction(
  type: OrderType,
  from: OrderStatus,
  to: OrderStatus,
): RestaurantAction | null {
  if (from === to) return null;
  // The kitchen's own steps, including one step back for a mistaken tap.
  if (from === 'new' && (to === 'preparing' || to === 'ready')) return 'kitchen.update';
  if (from === 'preparing' && (to === 'ready' || to === 'new')) return 'kitchen.update';
  if (from === 'ready' && to === 'preparing') return 'kitchen.update';
  // The hand-over, which depends on how the order leaves.
  if (from === 'ready' && to === FULFILMENT_STATUS[type]) {
    return type === 'dine_in' ? 'serve' : type === 'takeaway' ? 'pickup' : 'deliver';
  }
  return null;
}

/** Only an order the kitchen has not finished may be cancelled. */
export function cancellable(status: OrderStatus): boolean {
  return status === 'new' || status === 'preparing';
}

// ---------------------------------------------------------------------------
// Pricing — money never touches a float (DOCUMENT 27 RULE 17)
// ---------------------------------------------------------------------------

export const MONEY_SCALE = 2;

export function money(value: { toString(): string }): Decimal {
  return Decimal.parse(value.toString(), MONEY_SCALE);
}

/** amount × rate% rounded once to 0.01 (half away from zero). */
export function percentOf(amount: Decimal, ratePercent: Decimal): Decimal {
  // At scale 6 both the product and the division by 100 are exact.
  return amount
    .rescale(6)
    .multiply(ratePercent, 'none')
    .divideByInteger(100, 'none')
    .rescale(MONEY_SCALE, 'nearest');
}

export interface PricedLine {
  readonly basePrice: Decimal;
  readonly optionPrices: readonly Decimal[];
  readonly quantity: number;
}

export interface LineTotals {
  readonly unitPrice: Decimal;
  readonly lineTotal: Decimal;
}

export function priceLine(line: PricedLine): LineTotals {
  const unitPrice = Decimal.sum([line.basePrice, ...line.optionPrices], MONEY_SCALE);
  return { unitPrice, lineTotal: unitPrice.multiplyByInteger(line.quantity) };
}

export interface OrderTotals {
  readonly subtotal: Decimal;
  readonly discount: Decimal;
  readonly service: Decimal;
  readonly tax: Decimal;
  readonly total: Decimal;
}

/**
 * subtotal − discount, then the service charge (dine-in only) on that, then
 * tax on both — VAT in Egypt is charged on the service charge too.
 */
export function orderTotals(input: {
  readonly lines: readonly Decimal[];
  readonly discount: Decimal;
  readonly type: OrderType;
  readonly taxRate: Decimal;
  readonly serviceRate: Decimal;
  /** The cafe setting: menu prices already include VAT, so the tax is inside the total. */
  readonly pricesIncludeTax?: boolean;
}): OrderTotals | 'discount_too_large' {
  const subtotal = Decimal.sum(input.lines, MONEY_SCALE);
  if (input.discount.isNegative() || input.discount.compare(subtotal) > 0)
    return 'discount_too_large';
  const net = subtotal.subtract(input.discount);
  const service =
    input.type === 'dine_in' ? percentOf(net, input.serviceRate) : Decimal.zero(MONEY_SCALE);
  if (input.pricesIncludeTax) {
    const total = net.add(service);
    return {
      subtotal,
      discount: input.discount,
      service,
      tax: taxInside(total, input.taxRate),
      total,
    };
  }
  const tax = percentOf(net.add(service), input.taxRate);
  return { subtotal, discount: input.discount, service, tax, total: net.add(service).add(tax) };
}

/**
 * Whether a discount typed at the till is above what a cashier may give
 * alone: more than `limitPercent` of the subtotal. No limit: never.
 */
export function discountNeedsApproval(
  discount: Decimal,
  subtotal: Decimal,
  limitPercent: Decimal | null,
): boolean {
  if (limitPercent === null || !discount.isPositive()) return false;
  return discount.compare(percentOf(subtotal, limitPercent)) > 0;
}

// ---------------------------------------------------------------------------
// Tables: one bill from two orders
// ---------------------------------------------------------------------------

/**
 * The status two orders have once they are one bill, or null when they may
 * not be joined yet: one still cooking and one already on the table would
 * send served dishes back to the kitchen's screen.
 */
export function mergedStatus(a: OrderStatus, b: OrderStatus): OrderStatus | null {
  const pair = [a, b];
  const cooking = (s: OrderStatus): boolean => s === 'new' || s === 'preparing';
  const done = (s: OrderStatus): boolean => s === 'ready' || s === 'served';
  if (pair.every(cooking)) return pair.includes('preparing') ? 'preparing' : 'new';
  if (pair.every(done)) return pair.includes('ready') ? 'ready' : 'served';
  return null;
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

export const TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function minutesOf(time: string): number {
  const [h = '0', m = '0'] = time.split(':');
  return Number.parseInt(h, 10) * 60 + Number.parseInt(m, 10);
}

/** Scheduled minutes of one shift, minus the break; a shift may cross midnight. */
export function shiftMinutes(
  start: string | null,
  end: string | null,
  breakMinutes: number,
): number {
  if (!start || !end || !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) return 0;
  let span = minutesOf(end) - minutesOf(start);
  if (span <= 0) span += 24 * 60;
  return Math.max(0, span - breakMinutes);
}
