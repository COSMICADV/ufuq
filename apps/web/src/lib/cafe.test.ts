import { describe, expect, it } from 'vitest';

import { choiceProblem, choicesMinor, defaultChoices, isQuantity, toggleChoice } from './cafe';
import { cartTotals, taxInsideMinor } from './restaurant';
import type { MenuGroup } from './restaurant';

const milk: MenuGroup = {
  id: 'milk',
  name: 'Milk',
  min_choices: 1,
  max_choices: 1,
  choices: [
    { id: 'full', name: 'Full fat', price: '0.00', available: true },
    { id: 'oat', name: 'Oat', price: '15.00', available: true },
  ],
};
const syrup: MenuGroup = {
  id: 'syrup',
  name: 'Syrup',
  min_choices: 0,
  max_choices: 2,
  choices: [
    { id: 'van', name: 'Vanilla', price: '10.00', available: true },
    { id: 'car', name: 'Caramel', price: '12.00', available: true },
    { id: 'haz', name: 'Hazelnut', price: '10.00', available: true },
  ],
};

describe('choices at the till (as the server checks them)', () => {
  it('starts a required pick-one group on its first choice', () => {
    expect(defaultChoices([milk, syrup])).toEqual(['full']);
  });

  it('swaps within a pick-one group and stops a pick-several group when full', () => {
    expect(toggleChoice(milk, ['full'], 'oat')).toEqual(['oat']);
    expect(toggleChoice(syrup, ['oat', 'van'], 'car')).toEqual(['oat', 'van', 'car']);
    expect(toggleChoice(syrup, ['van', 'car'], 'haz')).toEqual(['van', 'car']);
    expect(toggleChoice(syrup, ['van', 'car'], 'van')).toEqual(['car']);
  });

  it('names the group whose rule is broken', () => {
    expect(choiceProblem([milk, syrup], [])).toEqual({ groupId: 'milk', problem: 'too_few' });
    expect(choiceProblem([milk], ['full', 'oat'])).toEqual({
      groupId: 'milk',
      problem: 'too_many',
    });
    expect(choiceProblem([milk, syrup], ['oat', 'van'])).toBeNull();
  });

  it('prices the chosen choices', () => {
    expect(choicesMinor([milk, syrup], ['oat', 'car'])).toBe(2700n);
  });

  it('accepts stock quantities with up to three decimals', () => {
    expect(isQuantity('0.018')).toBe(true);
    expect(isQuantity('0')).toBe(false);
    expect(isQuantity('0', true)).toBe(true);
    expect(isQuantity('1.2345')).toBe(false);
  });
});

describe('VAT inside menu prices', () => {
  it('takes the VAT out as the server does', () => {
    expect(taxInsideMinor(14500n, '14.00')).toBe(1781n);
    expect(taxInsideMinor(10000n, '14.00')).toBe(1228n);
    expect(taxInsideMinor(10000n, '0.00')).toBe(0n);
  });

  it('the total is the menu price when VAT is inside', () => {
    expect(
      cartTotals({
        lines: [10000n, 4500n],
        discount: '0',
        type: 'takeaway',
        taxRate: '14.00',
        serviceRate: '12.00',
        pricesIncludeTax: true,
      }),
    ).toMatchObject({ total: '145.00', tax: '17.81' });
    expect(
      cartTotals({
        lines: [10000n, 4500n],
        discount: '0',
        type: 'dine_in',
        taxRate: '14.00',
        serviceRate: '12.00',
        pricesIncludeTax: true,
      }),
    ).toMatchObject({ service: '17.40', total: '162.40', tax: '19.94' });
  });
});
