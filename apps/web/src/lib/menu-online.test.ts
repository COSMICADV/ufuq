import { describe, expect, it } from 'vitest';

import {
  addLine,
  bumpLine,
  cashDifference,
  columnOf,
  fromPrice,
  lineKeyOf,
  menuTotals,
  stepIndex,
  stepsFor,
  unitMinor,
} from './menu-online';
import type { DeliveryOrder, MenuCartLine, MenuPageItem } from './menu-online';

const burger: MenuPageItem = {
  id: 'burger',
  category_id: 'grill',
  name: 'Burger',
  description: null,
  price: '0.00',
  sizes: [
    { id: 'single', name: 'Single', price: '120.00' },
    { id: 'double', name: 'Double', price: '160.00' },
  ],
  options: [{ id: 'cheese', kind: 'extra', name: 'Cheese', price: '15.00' }],
  groups: [
    {
      id: 'sauce',
      name: 'Sauce',
      min_choices: 1,
      max_choices: 1,
      choices: [
        { id: 'bbq', name: 'BBQ', price: '0.00', available: true },
        { id: 'truffle', name: 'Truffle', price: '10.00', available: true },
      ],
    },
  ],
};
const fries: MenuPageItem = {
  ...burger,
  id: 'fries',
  price: '40.00',
  sizes: [],
  options: [],
  groups: [],
};

function line(item: MenuPageItem, quantity: number, sizeId: string | null = null): MenuCartLine {
  const parts = { sizeId, optionIds: [], choiceIds: [], notes: '' };
  return { key: lineKeyOf({ itemId: item.id, ...parts }), item, quantity, ...parts };
}

describe('menu cart', () => {
  it('prices a size, extras and choices', () => {
    expect(unitMinor(burger, 'double', ['cheese'], ['truffle'])).toBe(18500n);
    expect(fromPrice(burger)).toBe('120.00');
    expect(fromPrice(fries)).toBe('40.00');
  });

  it('adds the same line once, and drops it at zero', () => {
    let cart = addLine([], line(fries, 1));
    cart = addLine(cart, line(fries, 2));
    expect(cart.map((l) => l.quantity)).toEqual([3]);
    cart = addLine(cart, line(burger, 1, 'double'));
    expect(cart).toHaveLength(2);
    cart = bumpLine(cart, cart[1]?.key ?? '', -1);
    expect(cart.map((l) => l.item.id)).toEqual(['fries']);
  });

  it('adds VAT on top, the fee only for delivery, and knows the smallest order', () => {
    const page = {
      tax_rate: '14.00',
      prices_include_tax: false,
      delivery_fee: '15.00',
      min_order: '50.00',
    };
    const cart = [line(burger, 1, 'double'), line(fries, 2)];
    expect(menuTotals(cart, page, 'delivery')).toEqual({
      subtotal: '240.00',
      tax: '33.60',
      fee: '15.00',
      total: '288.60',
      short: '0.00',
    });
    expect(menuTotals(cart, page, 'pickup').total).toBe('273.60');
    expect(menuTotals([line(fries, 1)], page, 'pickup').short).toBe('10.00');
    // VAT inside menu prices: the total is the menu price.
    expect(
      menuTotals([line(fries, 2)], { ...page, prices_include_tax: true }, 'pickup'),
    ).toMatchObject({
      tax: '9.82',
      total: '80.00',
    });
  });
});

describe('the road', () => {
  it('shows delivery out on the road and pickup at the counter', () => {
    expect(stepsFor('delivery')).toEqual(['received', 'preparing', 'on_the_way', 'done']);
    expect(stepIndex({ mode: 'delivery', step: 'ready' })).toBe(1);
    expect(stepIndex({ mode: 'pickup', step: 'ready' })).toBe(2);
    expect(stepIndex({ mode: 'delivery', step: 'on_the_way' })).toBe(2);
  });

  it('sorts delivery orders into the screen columns', () => {
    const base = { status: 'preparing', out_at: null } as unknown as DeliveryOrder;
    expect(columnOf(base)).toBe('kitchen');
    expect(columnOf({ ...base, status: 'ready' })).toBe('waiting');
    expect(columnOf({ ...base, status: 'ready', out_at: '2026-12-22T10:00:00Z' })).toBe('road');
    expect(columnOf({ ...base, status: 'delivered' })).toBe('cash');
  });

  it('counts the cash difference in minor units', () => {
    expect(cashDifference('280.00', '288.60')).toBe(-860n);
    expect(cashDifference('300', '288.60')).toBe(1140n);
  });
});
