import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import {
  defaultCashMethod,
  expectedCash,
  netByMethod,
  paymentProblem,
  refundProblem,
  summarize,
} from './payment-rules.js';
import type { MoneyRow } from './payment-rules.js';

const m = (value: string): Decimal => Decimal.parse(value, 2);
const row = (methodId: string, kind: MoneyRow['kind'], amount: string): MoneyRow => ({
  methodId,
  kind,
  amount: m(amount),
});

describe('payment status of an order', () => {
  const total = m('250.00');

  it('is unpaid with nothing taken', () => {
    expect(summarize(total, [])).toMatchObject({ status: 'unpaid' });
    expect(summarize(total, []).due.toString()).toBe('250.00');
  });

  it('is partly paid by a split bill, then paid', () => {
    const half = summarize(total, [row('cash', 'cash', '100.00')]);
    expect(half.status).toBe('partial');
    expect(half.due.toString()).toBe('150.00');
    const full = summarize(total, [row('cash', 'cash', '100.00'), row('card', 'card', '150.00')]);
    expect(full.status).toBe('paid');
    expect(full.due.toString()).toBe('0.00');
  });

  it('tracks partial and full refunds', () => {
    const rows = [row('card', 'card', '250.00'), row('card', 'card', '-50.00')];
    const part = summarize(total, rows);
    expect(part.status).toBe('partially_refunded');
    // Giving money back does not make the customer owe it again.
    expect([part.paid, part.refunded, part.net, part.due].map(String)).toEqual([
      '250.00',
      '50.00',
      '200.00',
      '0.00',
    ]);
    expect(summarize(total, [...rows, row('card', 'card', '-200.00')]).status).toBe('refunded');
  });
});

describe('limits', () => {
  it('takes no more than is due', () => {
    expect(paymentProblem(m('50.00'), m('50.00'))).toBeNull();
    expect(paymentProblem(m('50.01'), m('50.00'))).toBe('too_large');
    expect(paymentProblem(m('1.00'), m('0.00'))).toBe('too_large');
    expect(paymentProblem(m('0.00'), m('10.00'))).toBe('invalid');
  });

  it('gives back no more than the method took', () => {
    const net = netByMethod([
      row('card', 'card', '200.00'),
      row('cash', 'cash', '50.00'),
      row('card', 'card', '-30.00'),
    ]);
    expect(net.get('card')?.toString()).toBe('170.00');
    expect(refundProblem(m('170.00'), net.get('card') ?? m('0'))).toBeNull();
    expect(refundProblem(m('170.01'), net.get('card') ?? m('0'))).toBe('too_large');
    expect(refundProblem(m('-1.00'), m('10.00'))).toBe('invalid');
  });
});

describe('what the drawer should hold', () => {
  it('is the opening cash plus cash taken less cash given back', () => {
    expect(
      expectedCash(m('500.00'), [
        row('cash', 'cash', '120.00'),
        row('card', 'card', '300.00'),
        row('cash', 'cash', '-20.00'),
        row('cash2', 'cash', '45.50'),
      ]).toString(),
    ).toBe('645.50');
  });
});

describe('the method every restaurant starts with', () => {
  it('is cash, named in the company language', () => {
    expect(defaultCashMethod('ar')).toEqual({ name: 'نقدي', kind: 'cash' });
    expect(defaultCashMethod('fr')).toEqual({ name: 'Espèces', kind: 'cash' });
    expect(defaultCashMethod('xx').name).toBe('Cash');
  });
});
