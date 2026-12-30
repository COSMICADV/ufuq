import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import { buildReceipt } from '../supermarket/eta-rules.js';

import { receiptLines } from './order-receipts.js';
import type { ReceiptOrder } from './order-receipts.js';
import { discountNeedsApproval, mergedStatus, orderTotals } from './restaurant-rules.js';

const m = (value: string): Decimal => Decimal.parse(value, 2);

function order(pricesIncludeTax: boolean, deliveryFee = '0.00'): ReceiptOrder {
  const lines = [
    { name: 'Latte', code: 'L', quantity: 3, unitPrice: m('33.33'), lineTotal: m('99.99') },
    { name: 'Water', code: 'W', quantity: 1, unitPrice: m('0.00'), lineTotal: m('0.00') },
    { name: 'Cake', code: 'C', quantity: 1, unitPrice: m('70.50'), lineTotal: m('70.50') },
  ];
  const totals = orderTotals({
    lines: lines.map((l) => l.lineTotal),
    discount: m('17.05'),
    type: 'dine_in',
    taxRate: m('14.00'),
    serviceRate: m('12.00'),
    pricesIncludeTax,
  });
  if (totals === 'discount_too_large') throw new Error('test order');
  return {
    lines,
    discount: totals.discount,
    discountName: 'Regular',
    service: totals.service,
    deliveryFee: m(deliveryFee),
    tax: totals.tax,
    total: totals.total.add(m(deliveryFee)),
    taxRate: m('14.00'),
    itemType: 'EGS',
    defaultCode: 'FOOD',
  };
}

describe('the lines of an order’s e-receipt', () => {
  it.each([
    ['VAT added on top', false, '0.00'],
    ['VAT inside the menu prices', true, '0.00'],
    ['VAT on top, with a delivery fee', false, '25.00'],
    ['VAT inside, with a delivery fee', true, '25.00'],
  ])('add up to the bill: %s', (_, inside, fee) => {
    const input = order(inside, fee);
    const { document } = buildReceipt({
      type: 's',
      issuedAt: new Date('2027-01-05T10:00:00Z'),
      receiptNumber: '1',
      previousUuid: '',
      referenceUuid: null,
      seller: {
        rin: '1',
        tradeName: 'x',
        branchCode: '0',
        governate: 'x',
        regionCity: 'x',
        street: 'x',
        buildingNumber: '1',
        deviceSerial: 'x',
        activityCode: '5610',
      },
      buyerMobile: null,
      vatRate: input.taxRate,
      lines: receiptLines(input),
      paymentMethod: 'C',
    });
    const total = Number((document.totalAmount as { text: string }).text);
    expect(Math.abs(total - Number(input.total.toString()))).toBeLessThan(0.01);
  });

  it('leaves a free dish out and names service as its own line', () => {
    expect(receiptLines(order(false)).map((l) => l.internalCode)).toEqual(['L', 'C', 'SERVICE']);
  });
});

describe('discounts above the limit', () => {
  it('compares with a percentage of the subtotal; no limit never asks', () => {
    const subtotal = m('130.00');
    expect(discountNeedsApproval(m('13.00'), subtotal, m('10.00'))).toBe(false);
    expect(discountNeedsApproval(m('13.01'), subtotal, m('10.00'))).toBe(true);
    expect(discountNeedsApproval(m('0.00'), subtotal, m('0.00'))).toBe(false);
    expect(discountNeedsApproval(m('0.01'), subtotal, m('0.00'))).toBe(true);
    expect(discountNeedsApproval(m('130.00'), subtotal, null)).toBe(false);
  });
});

describe('joining two tables', () => {
  it('joins orders at the same stage only', () => {
    expect(mergedStatus('new', 'new')).toBe('new');
    expect(mergedStatus('preparing', 'new')).toBe('preparing');
    expect(mergedStatus('served', 'ready')).toBe('ready');
    expect(mergedStatus('served', 'served')).toBe('served');
    expect(mergedStatus('new', 'served')).toBeNull();
    expect(mergedStatus('cancelled', 'new')).toBeNull();
  });
});
