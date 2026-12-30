import { describe, expect, it } from 'vitest';

import {
  canJoin,
  cartTotals,
  fromMinor,
  isMoney,
  isSeated,
  itemsShare,
  percentMinor,
  stationTickets,
  toMinor,
} from './restaurant';
import type { Order, OrderLine } from './restaurant';

describe('restaurant cart preview', () => {
  it('converts money strings without floats', () => {
    expect(toMinor('12.5')).toBe(1250n);
    expect(toMinor('0.05')).toBe(5n);
    expect(toMinor('abc')).toBe(0n);
    expect(fromMinor(123456n)).toBe('1234.56');
    expect(isMoney('10.123')).toBe(false);
  });

  it('rounds a percentage half away from zero, as the server does', () => {
    expect(fromMinor(percentMinor(toMinor('10.05'), '14.00'))).toBe('1.41');
    expect(fromMinor(percentMinor(toMinor('0.25'), '10.00'))).toBe('0.03');
  });

  it('matches the server for a dine-in order with discount, service and VAT', () => {
    // Same figures as the API test: 435.00, service 12%, VAT 14% → 555.41.
    const totals = cartTotals({
      lines: [toMinor('370.00'), toMinor('65.00')],
      discount: '',
      type: 'dine_in',
      taxRate: '14.00',
      serviceRate: '12.00',
    });
    expect(totals).toMatchObject({
      subtotal: '435.00',
      service: '52.20',
      tax: '68.21',
      total: '555.41',
      discountTooLarge: false,
    });
    const discounted = cartTotals({
      lines: [toMinor('200.00')],
      discount: '20',
      type: 'dine_in',
      taxRate: '14.00',
      serviceRate: '12.00',
    });
    expect(discounted.total).toBe('229.82');
  });

  it('charges no service on take-away and flags a discount above the subtotal', () => {
    expect(
      cartTotals({
        lines: [toMinor('200.00')],
        discount: '0',
        type: 'takeaway',
        taxRate: '14.00',
        serviceRate: '12.00',
      }).total,
    ).toBe('228.00');
    expect(
      cartTotals({
        lines: [toMinor('50.00')],
        discount: '60',
        type: 'takeaway',
        taxRate: '0',
        serviceRate: '0',
      }).discountTooLarge,
    ).toBe(true);
  });
});

const line = (id: string, quantity: number, total: string, more: Partial<OrderLine> = {}) =>
  ({ id, quantity, line_total: total, paid_quantity: 0, name: id, ...more }) as OrderLine;
const seated = (id: string, more: Partial<Order> = {}): Order =>
  ({
    id,
    type: 'dine_in',
    status: 'served',
    items: [],
    totals: { reward: '0.00', total: '100.00' },
    payment: { due: '100.00', lines: [] },
    ...more,
  }) as unknown as Order;

describe('a bill split by its items', () => {
  // The API test's own order: 3 lattes and a burger, 472.42 with service and VAT.
  const order = seated('a', {
    items: [line('latte', 3, '195.00'), line('burger', 1, '175.00')],
    totals: { total: '472.42' } as NonNullable<Order['totals']>,
    payment: { due: '472.42', lines: [] } as unknown as NonNullable<Order['payment']>,
  });

  it('shows the same share the server will accept', () => {
    expect(fromMinor(itemsShare(order, new Map([['latte', 1]])))).toBe('82.99');
    expect(itemsShare(order, new Map())).toBe(0n);
  });

  it('gives the last items everything still due', () => {
    const later = {
      ...order,
      items: [line('latte', 3, '195.00', { paid_quantity: 1 }), line('burger', 1, '175.00')],
      payment: { ...order.payment, due: '389.43' } as NonNullable<Order['payment']>,
    };
    const rest = new Map([
      ['latte', 2],
      ['burger', 1],
    ]);
    expect(fromMinor(itemsShare(later, rest))).toBe('389.43');
  });
});

describe('tables', () => {
  it('guests are seated until a served order is paid', () => {
    expect(isSeated(seated('a'))).toBe(true);
    expect(isSeated(seated('a', { payment: { due: '0.00', lines: [] } as never }))).toBe(false);
    expect(isSeated(seated('a', { status: 'cancelled' }))).toBe(false);
    expect(isSeated(seated('a', { type: 'takeaway' }))).toBe(false);
  });

  it('offers only orders at the same stage that nobody has started paying', () => {
    expect(canJoin(seated('a'), seated('b', { status: 'ready' }))).toBe(true);
    expect(canJoin(seated('a'), seated('b', { status: 'new' }))).toBe(false);
    expect(canJoin(seated('a'), seated('a'))).toBe(false);
    expect(
      canJoin(seated('a'), seated('b', { payment: { due: '50.00', lines: [{}] } as never })),
    ).toBe(false);
  });

  it('prints one kitchen ticket for each station', () => {
    const bar = { id: 'bar', name: 'Bar' };
    const tickets = stationTickets([
      line('latte', 1, '1', { station: bar }),
      line('burger', 1, '1'),
      line('tea', 1, '1', { station: bar }),
    ]);
    expect(tickets.map((x) => [x.station?.name ?? null, x.lines.map((l) => l.id)])).toEqual([
      ['Bar', ['latte', 'tea']],
      [null, ['burger']],
    ]);
  });
});
