import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import {
  canMove,
  lineCharge,
  newShopSlug,
  onlineTotals,
  readyProblem,
  settlementOf,
  SLUG_PATTERN,
} from './online-rules.js';
import type { PickLine } from './online-rules.js';

const m = (v: string) => Decimal.parse(v, 2);
const q = (v: string) => Decimal.parse(v, 3);
const line = (over: Partial<PickLine>): PickLine => ({
  state: 'waiting',
  quantity: q('2'),
  unitPrice: m('45.00'),
  pickedQuantity: null,
  swapUnitPrice: null,
  ...over,
});

describe('online order rules', () => {
  it('moves through six statuses; delivered orders are only settled', () => {
    expect(canMove('placed', 'picking')).toBe(true);
    expect(canMove('picking', 'ready')).toBe(true);
    expect(canMove('ready', 'out_for_delivery')).toBe(true);
    expect(canMove('out_for_delivery', 'delivered')).toBe(true);
    expect(canMove('out_for_delivery', 'ready')).toBe(true);
    expect(canMove('delivered', 'settled')).toBe(true);
    expect(canMove('delivered', 'cancelled')).toBe(false);
    expect(canMove('placed', 'delivered')).toBe(false);
    expect(canMove('settled', 'cancelled')).toBe(false);
    expect(canMove('nonsense', 'picking')).toBe(false);
  });

  it('charges what was packed', () => {
    expect(lineCharge(line({})).toString()).toBe('90.00');
    expect(lineCharge(line({ state: 'picked', pickedQuantity: q('1') })).toString()).toBe('45.00');
    expect(
      lineCharge(
        line({ state: 'swapped', pickedQuantity: q('2'), swapUnitPrice: m('50.00') }),
      ).toString(),
    ).toBe('100.00');
    expect(lineCharge(line({ state: 'missing' })).toString()).toBe('0.00');
    // A weighed line: 1.235 kg at 12.50.
    expect(
      lineCharge(
        line({ state: 'picked', unitPrice: m('12.50'), pickedQuantity: q('1.235') }),
      ).toString(),
    ).toBe('15.44');
  });

  it('adds the delivery fee only when something is delivered', () => {
    const t = onlineTotals([line({ state: 'picked', pickedQuantity: q('2') })], m('15.00'));
    expect([t.subtotal.toString(), t.deliveryFee.toString(), t.total.toString()]).toEqual([
      '90.00',
      '15.00',
      '105.00',
    ]);
    expect(onlineTotals([line({ state: 'missing' })], m('15.00')).total.toString()).toBe('0.00');
  });

  it('is ready when every line is decided and something is left', () => {
    expect(readyProblem([line({})])).toBe('not_picked');
    expect(readyProblem([line({ state: 'missing' })])).toBe('empty');
    expect(readyProblem([line({ state: 'missing' }), line({ state: 'picked' })])).toBeNull();
  });

  it('a rider hands in the cash orders; card orders are already paid', () => {
    const s = settlementOf([
      { total: m('105.00'), paidBy: 'cash' },
      { total: m('40.50'), paidBy: 'cash' },
      { total: m('200.00'), paidBy: 'card' },
    ]);
    expect(s.expectedCash.toString()).toBe('145.50');
    expect(s.cardTotal.toString()).toBe('200.00');
  });

  it('makes short readable links', () => {
    const slug = newShopSlug();
    expect(slug).toMatch(SLUG_PATTERN);
    expect(slug).toHaveLength(10);
    expect(slug).not.toMatch(/[01ilo]/);
  });
});
