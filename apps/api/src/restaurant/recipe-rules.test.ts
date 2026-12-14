import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import { averageCost, consumption, marginPercent, recipeCost, recipeFor } from './recipe-rules.js';
import type { RecipeLine } from './recipe-rules.js';

const q = (value: string): Decimal => Decimal.parse(value, 3);
const m = (value: string): Decimal => Decimal.parse(value, 2);

// A latte: 18 g coffee and 0.200 L milk; the large size has its own recipe.
const latte: RecipeLine[] = [
  { sizeId: null, productId: 'coffee', quantity: q('0.018') },
  { sizeId: null, productId: 'milk', quantity: q('0.200') },
  { sizeId: 'large', productId: 'coffee', quantity: q('0.027') },
  { sizeId: 'large', productId: 'milk', quantity: q('0.330') },
];

describe('which recipe a line uses', () => {
  it('uses the item recipe without a size', () => {
    expect(recipeFor(latte, null).map((l) => l.quantity.toString())).toEqual(['0.018', '0.200']);
  });

  it('uses a size of its own when it has one', () => {
    expect(recipeFor(latte, 'large').map((l) => l.quantity.toString())).toEqual(['0.027', '0.330']);
  });

  it('falls back to the item recipe for a size without lines', () => {
    expect(recipeFor(latte, 'small').map((l) => l.quantity.toString())).toEqual(['0.018', '0.200']);
  });

  it('is empty for an item without a recipe', () => {
    expect(recipeFor([], 'large')).toEqual([]);
  });
});

describe('what an order consumes', () => {
  it('sums each product across lines and units', () => {
    const used = consumption(
      [
        { itemId: 'latte', sizeId: null, quantity: 2 },
        { itemId: 'latte', sizeId: 'large', quantity: 1 },
        { itemId: 'water', sizeId: null, quantity: 3 },
      ],
      new Map([['latte', latte]]),
    );
    expect(used.get('coffee')?.toString()).toBe('0.063');
    expect(used.get('milk')?.toString()).toBe('0.730');
    expect(used.size).toBe(2);
  });
});

describe('what a dish costs', () => {
  const costs = new Map([
    ['coffee', m('900.00')], // per kg
    ['milk', m('42.50')], // per litre
  ]);

  it('costs one unit, rounding once at the end', () => {
    // 0.018 × 900 = 16.20; 0.200 × 42.50 = 8.50
    expect(recipeCost(recipeFor(latte, null), 1, costs)?.toString()).toBe('24.70');
  });

  it('multiplies by the units sold', () => {
    expect(recipeCost(recipeFor(latte, 'large'), 3, costs)?.toString()).toBe('114.98');
  });

  it('is unknown, not zero, without a recipe', () => {
    expect(recipeCost([], 1, costs)).toBeNull();
  });

  it('counts a product without a cost as zero', () => {
    expect(recipeCost(recipeFor(latte, null), 1, new Map([['milk', m('42.50')]]))?.toString()).toBe(
      '8.50',
    );
  });

  it('gives the margin over the price', () => {
    expect(marginPercent(m('65.00'), m('24.70'))).toBe('62.0');
    expect(marginPercent(m('65.00'), null)).toBeNull();
    expect(marginPercent(m('0.00'), m('1.00'))).toBeNull();
  });
});

describe('company-wide average cost', () => {
  it('weights each location by its quantity', () => {
    expect(
      averageCost(
        [
          { quantity: q('10.000'), averageCost: m('40.00') },
          { quantity: q('30.000'), averageCost: m('44.00') },
          { quantity: q('-2.000'), averageCost: m('99.00') },
        ],
        m('1.00'),
      ).toString(),
    ).toBe('43.00');
  });

  it('falls back to the cost price with no stock', () => {
    expect(averageCost([], m('38.75')).toString()).toBe('38.75');
  });
});
