/**
 * 1to1OS Business — Supermarket, phase 2a: the pure rules of buying — how
 * a purchase order moves, how much may still arrive, how a supplier's bill
 * is checked against the order and the delivery (the three-way match), and
 * what to reorder. No database here, so each rule is tested on its own.
 */

import { Decimal } from '@ufuq/money';

import { lineTotal, MONEY_SCALE, QUANTITY_SCALE } from './supermarket-rules.js';

export const ORDER_LINES_MAX = 200;

export type OrderStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'partially_received'
  | 'received'
  | 'closed'
  | 'cancelled';

export type Mover = 'owner' | 'buyer' | 'branch_manager';

/**
 * What a submitted order becomes. The owner and a buyer approve their own;
 * a branch manager's order is approved at once only when it is for their
 * own branch and every product on it is one the branch may order directly.
 */
export function statusOnSubmit(input: {
  readonly mover: Mover;
  readonly ownBranch: boolean;
  readonly allDirect: boolean;
}): 'approved' | 'submitted' {
  if (input.mover === 'owner' || input.mover === 'buyer') return 'approved';
  return input.ownBranch && input.allDirect ? 'approved' : 'submitted';
}

/** Cancel: only before anything has arrived. */
export function cancellable(status: OrderStatus, anythingArrived: boolean): boolean {
  return ['draft', 'submitted', 'approved'].includes(status) && !anythingArrived;
}

/** Close: stop waiting for the rest of an order that is partly in. */
export function closable(status: OrderStatus): boolean {
  return status === 'partially_received' || status === 'approved';
}

export function receivable(status: OrderStatus): boolean {
  return status === 'approved' || status === 'partially_received';
}

const q = (v: { toString(): string }): Decimal => Decimal.parse(v.toString(), QUANTITY_SCALE);
const zeroQ = (): Decimal => Decimal.zero(QUANTITY_SCALE);

/** What is still to arrive on a line: ordered, less accepted, less refused as damaged. */
export function outstanding(line: {
  readonly quantity: Decimal;
  readonly received: Decimal;
  readonly damaged: Decimal;
}): Decimal {
  const left = line.quantity.subtract(line.received).subtract(line.damaged);
  return left.isPositive() ? left : zeroQ();
}

/** After a delivery: every line accounted for (received or refused) means the order is in. */
export function statusAfterReceipt(
  lines: readonly {
    readonly quantity: Decimal;
    readonly received: Decimal;
    readonly damaged: Decimal;
  }[],
): 'received' | 'partially_received' {
  return lines.every((l) => !outstanding(l).isPositive()) ? 'received' : 'partially_received';
}

// ---------------------------------------------------------------------------
// The three-way match: order · receipt · bill
// ---------------------------------------------------------------------------

export type MismatchReason = 'more_than_received' | 'price_differs';

export interface Mismatch {
  readonly line_id: string;
  readonly reason: MismatchReason;
  /** The bill's figure and the one it was checked against. */
  readonly billed: string;
  readonly expected: string;
}

export interface BillLineInput {
  readonly lineId: string;
  readonly quantity: Decimal;
  readonly unitPrice: Decimal;
  /** From the order line. */
  readonly orderedPrice: Decimal;
  readonly received: Decimal;
  readonly billedBefore: Decimal;
}

/**
 * Each billed line must not bill more than has arrived (counting earlier
 * bills), at the price that was ordered. A bill that passes is "matched"
 * and may be paid; one that does not waits for the owner or a buyer.
 */
export function matchBill(lines: readonly BillLineInput[]): {
  readonly status: 'matched' | 'needs_review';
  readonly mismatches: Mismatch[];
  readonly total: Decimal;
} {
  const mismatches: Mismatch[] = [];
  for (const line of lines) {
    const allowed = line.received.subtract(line.billedBefore);
    if (line.quantity.compare(allowed) > 0) {
      mismatches.push({
        line_id: line.lineId,
        reason: 'more_than_received',
        billed: line.quantity.toString(),
        expected: (allowed.isPositive() ? allowed : zeroQ()).toString(),
      });
    }
    if (!line.unitPrice.equals(line.orderedPrice)) {
      mismatches.push({
        line_id: line.lineId,
        reason: 'price_differs',
        billed: line.unitPrice.toString(),
        expected: line.orderedPrice.toString(),
      });
    }
  }
  const total = Decimal.sum(
    lines.map((l) => lineTotal(l.quantity, l.unitPrice)),
    MONEY_SCALE,
  );
  return { status: mismatches.length === 0 ? 'matched' : 'needs_review', mismatches, total };
}

// ---------------------------------------------------------------------------
// Reordering
// ---------------------------------------------------------------------------

/**
 * Below its minimum, a product is reordered up to twice its minimum, less
 * what is already on order. Pieces round up to whole numbers.
 */
export function reorderQuantity(input: {
  readonly minimum: Decimal;
  readonly onHand: Decimal;
  readonly onOrder: Decimal;
  readonly soldByWeight: boolean;
}): Decimal | null {
  if (!input.minimum.isPositive()) return null;
  if (input.onHand.add(input.onOrder).compare(input.minimum) >= 0) return null;
  const want = input.minimum.multiplyByInteger(2).subtract(input.onHand).subtract(input.onOrder);
  if (!want.isPositive()) return null;
  if (input.soldByWeight) return want;
  const whole = want.rescale(0, 'up').rescale(QUANTITY_SCALE);
  return whole;
}

export { q as quantityOf };
