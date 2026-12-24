import { describe, expect, it } from 'vitest';

import { money } from './restaurant-rules.js';
import { changePercent, hourIn, lineNets, orderNet, summarize } from './sales-rules.js';
import type { SalesOrderRow } from './sales-rules.js';

const m = (v: string) => money(v);

function order(over: Partial<SalesOrderRow> = {}): SalesOrderRow {
  return {
    branchId: 'b1',
    type: 'dine_in',
    channel: 'pos',
    status: 'served',
    day: '2026-12-20',
    hour: 13,
    subtotal: m('100'),
    discount: m('0'),
    tax: m('14'),
    service: m('0'),
    deliveryFee: m('0'),
    total: m('114'),
    items: [
      {
        menuItemId: 'latte',
        name: 'Latte',
        sizeName: 'Large',
        categoryId: 'hot',
        quantity: 2,
        lineTotal: m('60'),
        cost: m('20'),
      },
      {
        menuItemId: 'cake',
        name: 'Cake',
        sizeName: null,
        categoryId: 'food',
        quantity: 1,
        lineTotal: m('40'),
        cost: m('15'),
      },
    ],
    ...over,
  };
}

describe('restaurant sales report', () => {
  it('takes VAT, service and the delivery fee out of net sales, on top of prices or inside them', () => {
    expect(orderNet(order()).toString()).toBe('100.00');
    // VAT inside the prices (the cafe setting): 100 total, 12.28 of it VAT.
    expect(orderNet(order({ tax: m('12.28'), total: m('100') })).toString()).toBe('87.72');
    expect(
      orderNet(
        order({
          type: 'delivery',
          deliveryFee: m('20'),
          discount: m('10'),
          tax: m('12.60'),
          total: m('122.60'),
        }),
      ).toString(),
    ).toBe('90.00');
  });

  it('shares a discount across lines so they add up to the order exactly', () => {
    const o = order({
      discount: m('10'),
      tax: m('12.60'),
      total: m('102.60'),
      items: [
        {
          menuItemId: 'a',
          name: 'A',
          sizeName: null,
          categoryId: null,
          quantity: 1,
          lineTotal: m('33.33'),
          cost: null,
        },
        {
          menuItemId: 'b',
          name: 'B',
          sizeName: null,
          categoryId: null,
          quantity: 1,
          lineTotal: m('33.33'),
          cost: null,
        },
        {
          menuItemId: 'c',
          name: 'C',
          sizeName: null,
          categoryId: null,
          quantity: 1,
          lineTotal: m('33.34'),
          cost: null,
        },
      ],
    });
    const shares = lineNets(o);
    expect(shares.map(String)).toEqual(['30.00', '30.00', '30.00']);
  });

  it('sums by day, hour, product, category and method; cancelled orders apart', () => {
    const report = summarize(
      [
        order(),
        order({ day: '2026-12-21', hour: 9, type: 'takeaway' }),
        order({ status: 'cancelled', total: m('50') }),
      ],
      [
        { methodId: 'cash', kind: 'cash', type: 'payment', amount: m('114'), tip: m('5') },
        { methodId: 'card', kind: 'card', type: 'payment', amount: m('114'), tip: m('0') },
        { methodId: 'cash', kind: 'cash', type: 'refund', amount: m('14'), tip: m('0') },
      ],
      ['2026-12-20', '2026-12-21', '2026-12-22'],
    );
    expect(report.totals).toMatchObject({
      orders: 2,
      net_sales: '200.00',
      tax: '28.00',
      total: '228.00',
      average_order: '100.00',
      cost: '70.00',
      margin_percent: '65.0',
      cancelled_orders: 1,
      cancelled_total: '50.00',
    });
    expect(report.by_day.map((d) => [d.key, d.orders])).toEqual([
      ['2026-12-20', 1],
      ['2026-12-21', 1],
      ['2026-12-22', 0],
    ]);
    expect(report.by_hour).toHaveLength(24);
    expect(report.by_hour[13]).toMatchObject({ orders: 1, net_sales: '100.00' });
    expect(report.by_type.map((t) => t.orders)).toEqual([1, 1, 0]);
    expect(report.products[0]).toMatchObject({
      name: 'Latte',
      units: 4,
      net_sales: '120.00',
      margin_percent: '66.7',
    });
    expect(report.categories.map((c) => [c.category_id, c.share_percent])).toEqual([
      ['hot', '60.0'],
      ['food', '40.0'],
    ]);
    expect(report.by_day[2]!.share_percent).toBe('0.0');
    expect(report.methods.find((x) => x.method_id === 'cash')).toMatchObject({
      payments: '114.00',
      refunds: '14.00',
      net: '100.00',
      tips: '5.00',
      count: 1,
    });
  });

  it('shows no cost or margin unless every unit’s cost is known', () => {
    const o = order();
    const report = summarize(
      [{ ...o, items: [o.items[0]!, { ...o.items[1]!, cost: null }] }],
      [],
      ['2026-12-20'],
    );
    expect(report.totals.cost).toBeNull();
    expect(report.products.find((p) => p.name === 'Cake')).toMatchObject({
      cost: null,
      margin_percent: null,
    });
    expect(report.products.find((p) => p.name === 'Latte')!.margin_percent).toBe('66.7');
  });

  it('compares with the period before, and reads the hour in the company’s zone', () => {
    expect(changePercent(m('150'), m('100'))).toBe('50.0');
    expect(changePercent(m('80'), m('100'))).toBe('-20.0');
    expect(changePercent(m('80'), m('0'))).toBeNull();
    // 22:30 UTC on 20 December is 00:30 in Cairo (UTC+2).
    expect(hourIn(new Date('2026-12-20T22:30:00Z'), 'Africa/Cairo')).toBe(0);
    expect(hourIn(new Date('2026-12-20T22:30:00Z'), 'UTC')).toBe(22);
  });
});
