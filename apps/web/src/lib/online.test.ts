import { describe, expect, it } from 'vitest';

import { bump, cartTotals, dayBefore, shopLink, stepOf } from './online';
import type { ShopProduct } from './online';

const rice: ShopProduct = {
  id: 'rice',
  name_ar: 'أرز',
  name_en: 'Rice',
  unit: 'piece',
  price: '45.00',
  sold_by_weight: false,
};
const tomato: ShopProduct = {
  ...rice,
  id: 'tomato',
  price: '12.50',
  sold_by_weight: true,
  unit: 'kg',
};

describe('online cart', () => {
  it('steps by a piece, or a quarter kilo', () => {
    expect(stepOf(rice)).toBe('1');
    expect(stepOf(tomato)).toBe('0.250');
    let cart = bump([], rice, 1);
    cart = bump(cart, rice, 1);
    cart = bump(cart, tomato, 1);
    cart = bump(cart, tomato, 1);
    expect(cart.map((l) => [l.product.id, l.quantity])).toEqual([
      ['rice', '2.000'],
      ['tomato', '0.500'],
    ]);
    cart = bump(cart, tomato, -1);
    cart = bump(cart, tomato, -1);
    expect(cart).toHaveLength(1);
  });

  it('adds the delivery fee to a cart with something in it, and knows how far from the minimum', () => {
    const cart = bump(bump([], rice, 1), tomato, 1);
    // 45 + 3.13 (0.25 × 12.50, rounded)
    const t = cartTotals(cart, '15.00', '50.00');
    expect([t.subtotal, t.fee, t.total, t.short]).toEqual([4813n, 1500n, 6313n, 187n]);
    expect(cartTotals([], '15.00', '0').fee).toBe(0n);
  });

  it('builds the page link and yesterday', () => {
    expect(shopLink('https://app.1to1os.com', 'ar', 'abc123defg')).toBe(
      'https://app.1to1os.com/ar/shop/abc123defg',
    );
    expect(dayBefore('2026-03-01')).toBe('2026-02-28');
  });
});
