import { describe, expect, it } from 'vitest';

import {
  cancellable,
  closable,
  matchBill,
  outstanding,
  quantityOf,
  reorderQuantity,
  statusAfterReceipt,
  statusOnSubmit,
} from './buying-rules.js';
import { money } from './supermarket-rules.js';

const q = quantityOf;

describe('purchase order approval', () => {
  it('the owner and a buyer approve their own orders', () => {
    expect(statusOnSubmit({ mover: 'owner', ownBranch: false, allDirect: false })).toBe('approved');
    expect(statusOnSubmit({ mover: 'buyer', ownBranch: false, allDirect: false })).toBe('approved');
  });

  it('a branch manager orders daily goods for their own branch without waiting', () => {
    expect(statusOnSubmit({ mover: 'branch_manager', ownBranch: true, allDirect: true })).toBe(
      'approved',
    );
    expect(statusOnSubmit({ mover: 'branch_manager', ownBranch: true, allDirect: false })).toBe(
      'submitted',
    );
    expect(statusOnSubmit({ mover: 'branch_manager', ownBranch: false, allDirect: true })).toBe(
      'submitted',
    );
  });

  it('cancels only before anything arrives; closes an order partly in', () => {
    expect(cancellable('approved', false)).toBe(true);
    expect(cancellable('approved', true)).toBe(false);
    expect(cancellable('received', false)).toBe(false);
    expect(closable('partially_received')).toBe(true);
    expect(closable('draft')).toBe(false);
  });
});

describe('receiving', () => {
  it('counts what is still to come, with refused damaged goods as accounted for', () => {
    expect(outstanding({ quantity: q('10'), received: q('6'), damaged: q('1') }).toString()).toBe(
      '3.000',
    );
    expect(
      statusAfterReceipt([
        { quantity: q('10'), received: q('9'), damaged: q('1') },
        { quantity: q('5'), received: q('5'), damaged: q('0') },
      ]),
    ).toBe('received');
    expect(statusAfterReceipt([{ quantity: q('10'), received: q('4'), damaged: q('0') }])).toBe(
      'partially_received',
    );
  });
});

describe('the three-way match', () => {
  const line = {
    lineId: 'a',
    unitPrice: money('30.00'),
    orderedPrice: money('30.00'),
    received: q('10'),
    billedBefore: q('0'),
  };

  it('a bill for what arrived, at the ordered price, matches', () => {
    const result = matchBill([{ ...line, quantity: q('10') }]);
    expect(result.status).toBe('matched');
    expect(result.total.toString()).toBe('300.00');
  });

  it('billing more than arrived, or another price, waits for review', () => {
    const more = matchBill([{ ...line, quantity: q('12') }]);
    expect(more.status).toBe('needs_review');
    expect(more.mismatches[0]).toMatchObject({ reason: 'more_than_received', expected: '10.000' });
    const dearer = matchBill([{ ...line, quantity: q('10'), unitPrice: money('31.50') }]);
    expect(dearer.mismatches[0]).toMatchObject({
      reason: 'price_differs',
      billed: '31.50',
      expected: '30.00',
    });
    const again = matchBill([{ ...line, quantity: q('5'), billedBefore: q('8') }]);
    expect(again.mismatches[0]).toMatchObject({ reason: 'more_than_received', expected: '2.000' });
  });
});

describe('reordering', () => {
  it('orders up to twice the minimum, less what is on order, in whole pieces', () => {
    expect(
      reorderQuantity({
        minimum: q('10'),
        onHand: q('3'),
        onOrder: q('0'),
        soldByWeight: false,
      })?.toString(),
    ).toBe('17.000');
    expect(
      reorderQuantity({ minimum: q('10'), onHand: q('3'), onOrder: q('8'), soldByWeight: false }),
    ).toBeNull();
    expect(
      reorderQuantity({
        minimum: q('5'),
        onHand: q('1.25'),
        onOrder: q('0'),
        soldByWeight: true,
      })?.toString(),
    ).toBe('8.750');
    expect(
      reorderQuantity({
        minimum: q('4'),
        onHand: q('1.5'),
        onOrder: q('0'),
        soldByWeight: false,
      })?.toString(),
    ).toBe('7.000');
    expect(
      reorderQuantity({ minimum: q('0'), onHand: q('0'), onOrder: q('0'), soldByWeight: false }),
    ).toBeNull();
  });
});
