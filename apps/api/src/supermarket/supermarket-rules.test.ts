import type { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import {
  basketTotals,
  change,
  lineTotal,
  money,
  quantity,
  quantityProblem,
  refundFor,
  refundMethodProblem,
  returnable,
  supermarketRoleAllows,
  tenderProblem,
  vatIncluded,
} from './supermarket-rules.js';

const m = (v: string): Decimal => money(v);
const q = (v: string): Decimal => quantity(v);

describe('supermarket roles', () => {
  it('a cashier sells; only a supervisor approves, voids and takes returns', () => {
    expect(supermarketRoleAllows('cashier', 'sell')).toBe(true);
    expect(supermarketRoleAllows('cashier', 'approve')).toBe(false);
    expect(supermarketRoleAllows('cashier', 'void')).toBe(false);
    expect(supermarketRoleAllows('cashier', 'return')).toBe(false);
    expect(supermarketRoleAllows('supervisor', 'approve')).toBe(true);
    expect(supermarketRoleAllows('supervisor', 'sales.view_branch')).toBe(true);
    expect(supermarketRoleAllows('waiter', 'sell')).toBe(false);
    expect(supermarketRoleAllows(null, 'sell')).toBe(false);
  });
});

describe('quantities and prices', () => {
  it('pieces sell whole; weighed goods any amount above zero', () => {
    expect(quantityProblem(q('2'), false)).toBeNull();
    expect(quantityProblem(q('1.5'), false)).toBe('whole');
    expect(quantityProblem(q('1.235'), true)).toBeNull();
    expect(quantityProblem(q('0'), true)).toBe('invalid');
    expect(quantityProblem(q('-1'), false)).toBe('invalid');
  });

  it('rounds a weighed line once, to the piastre', () => {
    expect(lineTotal(q('1.235'), m('45.90')).toString()).toBe('56.69');
    expect(lineTotal(q('3'), m('12.50')).toString()).toBe('37.50');
  });

  it('finds the VAT inside a shelf price', () => {
    expect(vatIncluded(m('114.00'), m('14.00')).toString()).toBe('14.00');
    expect(vatIncluded(m('10.00'), m('14.00')).toString()).toBe('1.23');
    expect(vatIncluded(m('50.00'), m('0.00')).toString()).toBe('0.00');
  });

  it('totals a basket at its own prices and at what is charged', () => {
    const totals = basketTotals([
      { quantity: q('2'), listPrice: m('10.00'), unitPrice: m('10.00') },
      { quantity: q('1'), listPrice: m('30.00'), unitPrice: m('25.00') },
    ]);
    expect(totals.subtotal.toString()).toBe('50.00');
    expect(totals.total.toString()).toBe('45.00');
    expect(totals.overridden).toBe(true);
  });
});

describe('paying', () => {
  it('needs payments that make the total exactly, and change only from cash', () => {
    const total = m('87.50');
    expect(tenderProblem(total, [])).toEqual({ field: 'payments', code: 'required' });
    expect(
      tenderProblem(total, [{ kind: 'cash', amount: m('87.50'), tendered: m('100.00') }]),
    ).toBeNull();
    expect(
      tenderProblem(total, [
        { kind: 'cash', amount: m('50.00'), tendered: null },
        { kind: 'card', amount: m('37.50'), tendered: null },
      ]),
    ).toBeNull();
    expect(tenderProblem(total, [{ kind: 'card', amount: m('80.00'), tendered: null }])).toEqual({
      field: 'payments',
      code: 'not_equal',
    });
    expect(
      tenderProblem(total, [{ kind: 'card', amount: m('87.50'), tendered: m('90.00') }]),
    ).toEqual({ field: 'tendered', code: 'not_cash', index: 0 });
    expect(
      tenderProblem(total, [{ kind: 'cash', amount: m('87.50'), tendered: m('80.00') }]),
    ).toEqual({ field: 'tendered', code: 'too_small', index: 0 });
    expect(
      change([
        { kind: 'cash', amount: m('87.50'), tendered: m('100.00') },
        { kind: 'card', amount: m('0.01'), tendered: null },
      ]).toString(),
    ).toBe('12.50');
  });
});

describe('returns', () => {
  it('never gives back more than is left of a line', () => {
    expect(returnable(q('3'), q('1')).toString()).toBe('2.000');
    expect(returnable(q('3'), q('3')).toString()).toBe('0.000');
  });

  it('the last of a line refunds exactly what is left of its total', () => {
    const line = {
      unitPrice: m('3.33'),
      soldQuantity: q('3'),
      lineTotal: m('10.00'),
    };
    const first = refundFor({
      ...line,
      quantity: q('1'),
      returnedQuantity: q('0'),
      refundedSoFar: m('0.00'),
    });
    expect(first.toString()).toBe('3.33');
    const rest = refundFor({
      ...line,
      quantity: q('2'),
      returnedQuantity: q('1'),
      refundedSoFar: first,
    });
    expect(rest.toString()).toBe('6.67');
  });

  it('a method gives back no more than it took', () => {
    expect(refundMethodProblem(m('20.00'), m('25.00'))).toBeNull();
    expect(refundMethodProblem(m('30.00'), m('25.00'))).toBe('too_large');
    expect(refundMethodProblem(m('0.00'), m('25.00'))).toBe('invalid');
  });
});
