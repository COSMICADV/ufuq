/**
 * 1to1OS Business — Supermarket, phase 1: the pure rules of the till — who
 * may do what, how a basket is priced, how it is paid, and how much of a
 * sale may still be given back. No database here, so each rule is tested on
 * its own.
 *
 *   - Prices come from the product (shelf prices include VAT). A cashier
 *     changing a price needs a supervisor's approval at the till.
 *   - A product sold in pieces sells whole numbers; one sold by weight any
 *     quantity to three decimals.
 *   - The money handed over must cover the total exactly; cash may be more
 *     than its share, and the difference is the change.
 *   - A return never gives back more of a line than was sold, less what
 *     earlier returns gave back; it refunds the price that was charged.
 */

import { Decimal } from '@ufuq/money';

import type { PaymentKind } from '../restaurant/payment-rules.js';

export const MONEY_SCALE = 2;
export const QUANTITY_SCALE = 3;
export const SALE_LINES_MAX = 300;
export const PIN_PATTERN = /^[0-9]{4,6}$/;

// ---------------------------------------------------------------------------
// Roles and actions
// ---------------------------------------------------------------------------

export const SUPERMARKET_ACTIONS = [
  /** Sell at a till (needs an open shift). */
  'sell',
  /** See the sales of one's own shifts. */
  'sales.view_own',
  /** See every sale and shift of the branch. */
  'sales.view_branch',
  /** Approve a price change, a void, a return or a drawer that does not match. */
  'approve',
  'void',
  'return',
  'cash.move',
  // Phase 2a: buying.
  /** See purchase orders (a branch role: its own branch's warehouse only). */
  'buy.view',
  /** Draft and submit purchase orders. */
  'buy.create',
  /** Approve purchase orders, and approve and pay supplier bills. */
  'buy.approve',
  /** Receive a delivery against an approved order. */
  'receive',
  // Phase 2b: fresh food.
  /** See lots near their expiry, mark them down, write them off, print shelf labels (a branch role: its own branch). */
  'fresh',
  /** Set branch prices and schedule price changes, for every branch. */
  'prices',
  // Phase 4: online orders.
  /** Pick and pack online orders (and call the customer about a swap). */
  'online.pick',
  /** See every online order of the branch, give it to a rider, cancel it. */
  'online.manage',
  /** Deliver: take an order out, mark it delivered, see one's own run. */
  'online.deliver',
  /** Take a rider's cash at the till, turning delivered orders into sales. */
  'online.settle',
] as const;
export type SupermarketAction = (typeof SUPERMARKET_ACTIONS)[number];

export type SupermarketRole =
  | 'cashier'
  | 'supervisor'
  | 'branch_manager'
  | 'buyer'
  | 'picker'
  | 'delivery';

const SUPERVISOR: readonly SupermarketAction[] = [
  'sell',
  'sales.view_own',
  'sales.view_branch',
  'approve',
  'void',
  'return',
  'cash.move',
  'buy.view',
  'receive',
  'fresh',
  'online.pick',
  'online.manage',
  'online.settle',
];

export const SUPERMARKET_ROLE_ACTIONS: Readonly<
  Record<SupermarketRole, readonly SupermarketAction[]>
> = {
  cashier: ['sell', 'sales.view_own', 'cash.move', 'online.settle'],
  supervisor: SUPERVISOR,
  // A supervisor who also orders for their own branch.
  branch_manager: [...SUPERVISOR, 'buy.create'],
  // Head-office buying, for every warehouse; no till.
  buyer: ['buy.view', 'buy.create', 'buy.approve', 'receive', 'fresh', 'prices'],
  picker: ['online.pick'],
  // The store's own rider.
  delivery: ['online.deliver'],
};

/** The roles that work for one branch only (a buyer works for all of them). */
export const BRANCH_ROLES: readonly SupermarketRole[] = [
  'cashier',
  'supervisor',
  'branch_manager',
  'picker',
  'delivery',
];

export function isSupermarketRole(role: string | null): role is SupermarketRole {
  return role !== null && role in SUPERMARKET_ROLE_ACTIONS;
}

export function supermarketRoleAllows(role: string | null, action: SupermarketAction): boolean {
  if (!isSupermarketRole(role)) return false;
  return SUPERMARKET_ROLE_ACTIONS[role].includes(action);
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

export function money(value: { toString(): string }): Decimal {
  return Decimal.parse(value.toString(), MONEY_SCALE);
}

export function quantity(value: { toString(): string }): Decimal {
  return Decimal.parse(value.toString(), QUANTITY_SCALE);
}

/** A quantity a product may be sold in: more than zero, and whole unless weighed. */
export function quantityProblem(q: Decimal, soldByWeight: boolean): 'invalid' | 'whole' | null {
  if (!q.isPositive()) return 'invalid';
  if (!soldByWeight && !q.rescale(0, 'down').rescale(QUANTITY_SCALE).equals(q)) return 'whole';
  return null;
}

/** quantity × unit price, rounded once to 0.01 (half away from zero). */
export function lineTotal(q: Decimal, unitPrice: Decimal): Decimal {
  return unitPrice.rescale(6).multiply(q, 'none').rescale(MONEY_SCALE, 'nearest');
}

/** The VAT inside a VAT-inclusive total: total × rate ÷ (100 + rate), rounded once. */
export function vatIncluded(total: Decimal, ratePercent: Decimal): Decimal {
  if (!ratePercent.isPositive()) return Decimal.zero(MONEY_SCALE);
  const rate = ratePercent.rescale(MONEY_SCALE);
  // At scale 8 the product is exact and the division's rounding is far below a piastre.
  return total
    .rescale(8)
    .multiply(rate, 'none')
    .divide(rate.add(Decimal.parse('100', MONEY_SCALE)), 'nearest')
    .rescale(MONEY_SCALE, 'nearest');
}

export interface PricedLine {
  readonly quantity: Decimal;
  readonly listPrice: Decimal;
  readonly unitPrice: Decimal;
  /** A scale label's price: the line charges exactly this. */
  readonly labelTotal?: Decimal | null;
  /** The label was printed at another price than the product's now (a price change). */
  readonly labelMismatch?: boolean;
  /** Taken off by a promotion. */
  readonly discount?: Decimal | null;
  /** Offline: what the till charged, kept as it was. */
  readonly charged?: Decimal | null;
}

/** What a line charges: as charged offline, its label's price, or quantity × unit price less any promotion. */
export function lineCharge(l: PricedLine): Decimal {
  if (l.charged) return l.charged;
  if (l.labelTotal) return l.labelTotal;
  const gross = lineTotal(l.quantity, l.unitPrice);
  return l.discount ? gross.subtract(l.discount) : gross;
}

export interface BasketTotals {
  /** At the products' own prices. */
  readonly subtotal: Decimal;
  /** What is charged. */
  readonly total: Decimal;
  readonly overridden: boolean;
}

export function basketTotals(lines: readonly PricedLine[]): BasketTotals {
  const subtotal = Decimal.sum(
    lines.map((l) =>
      l.labelTotal && !l.labelMismatch ? l.labelTotal : lineTotal(l.quantity, l.listPrice),
    ),
    MONEY_SCALE,
  );
  const total = Decimal.sum(lines.map(lineCharge), MONEY_SCALE);
  return {
    subtotal,
    total,
    overridden: lines.some((l) => !l.unitPrice.equals(l.listPrice) || l.labelMismatch === true),
  };
}

// ---------------------------------------------------------------------------
// Paying
// ---------------------------------------------------------------------------

export interface Tender {
  readonly kind: PaymentKind;
  readonly amount: Decimal;
  /** Cash handed over; null when exactly the amount. */
  readonly tendered: Decimal | null;
}

export type TenderProblem =
  | { readonly field: 'payments'; readonly code: 'required' | 'not_equal' }
  | { readonly field: 'tendered'; readonly code: 'not_cash' | 'too_small'; readonly index: number }
  | { readonly field: 'amount'; readonly code: 'invalid'; readonly index: number };

/** The payments of a sale: each positive, together exactly the total. */
export function tenderProblem(total: Decimal, tenders: readonly Tender[]): TenderProblem | null {
  if (tenders.length === 0) {
    return total.isPositive() ? { field: 'payments', code: 'required' } : null;
  }
  for (const [index, t] of tenders.entries()) {
    if (!t.amount.isPositive()) return { field: 'amount', code: 'invalid', index };
    if (t.tendered !== null) {
      if (t.kind !== 'cash') return { field: 'tendered', code: 'not_cash', index };
      if (t.tendered.compare(t.amount) < 0) return { field: 'tendered', code: 'too_small', index };
    }
  }
  const paid = Decimal.sum(
    tenders.map((t) => t.amount),
    MONEY_SCALE,
  );
  if (!paid.equals(total)) return { field: 'payments', code: 'not_equal' };
  return null;
}

/** The change to give back for cash handed over. */
export function change(tenders: readonly Tender[]): Decimal {
  return Decimal.sum(
    tenders.map((t) =>
      t.tendered === null ? Decimal.zero(MONEY_SCALE) : t.tendered.subtract(t.amount),
    ),
    MONEY_SCALE,
  );
}

// ---------------------------------------------------------------------------
// Returns
// ---------------------------------------------------------------------------

/** How much of a sold line can still come back. */
export function returnable(sold: Decimal, alreadyReturned: Decimal): Decimal {
  const left = sold.subtract(alreadyReturned);
  return left.isPositive() ? left : Decimal.zero(QUANTITY_SCALE);
}

/**
 * What a returned quantity refunds: the line's charged price for it. The
 * last of a line refunds exactly what is left of its total, so rounding
 * never makes a line give back more (or less) than it took.
 */
export function refundFor(input: {
  readonly quantity: Decimal;
  readonly unitPrice: Decimal;
  readonly soldQuantity: Decimal;
  readonly lineTotal: Decimal;
  readonly returnedQuantity: Decimal;
  readonly refundedSoFar: Decimal;
}): Decimal {
  const after = input.returnedQuantity.add(input.quantity);
  if (after.equals(input.soldQuantity)) return input.lineTotal.subtract(input.refundedSoFar);
  // A share of what the line charged, so a promotion's discount comes back in proportion.
  return input.lineTotal
    .rescale(8)
    .multiply(input.quantity, 'none')
    .divide(input.soldQuantity.rescale(8), 'nearest')
    .rescale(MONEY_SCALE, 'nearest');
}

/** Money given back through one method: never more than that method took on the sale. */
export function refundMethodProblem(
  amount: Decimal,
  netTaken: Decimal,
): 'invalid' | 'too_large' | null {
  if (!amount.isPositive()) return 'invalid';
  if (amount.compare(netTaken) > 0) return 'too_large';
  return null;
}
