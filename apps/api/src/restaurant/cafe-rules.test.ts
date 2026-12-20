import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import {
  batchUse,
  checkChoices,
  countGap,
  groupRuleProblem,
  statusAfterMade,
  taxInside,
  totalUse,
  unitCostOf,
  unitRecipe,
} from './cafe-rules.js';
import type { ChoiceRule } from './cafe-rules.js';
import { orderTotals } from './restaurant-rules.js';

const m = (v: string): Decimal => Decimal.parse(v, 2);
const q = (v: string): Decimal => Decimal.parse(v, 3);

const milk: ChoiceRule = {
  id: 'milk',
  name: 'Milk',
  minChoices: 1,
  maxChoices: 1,
  choices: [
    { id: 'full', name: 'Full fat', price: m('0'), available: true },
    { id: 'oat', name: 'Oat', price: m('15'), available: true },
    { id: 'soy', name: 'Soy', price: m('15'), available: false },
  ],
};
const syrup: ChoiceRule = {
  id: 'syrup',
  name: 'Syrup',
  minChoices: 0,
  maxChoices: 2,
  choices: [
    { id: 'van', name: 'Vanilla', price: m('10'), available: true },
    { id: 'car', name: 'Caramel', price: m('10'), available: true },
    { id: 'haz', name: 'Hazelnut', price: m('10'), available: true },
  ],
};

describe('choice groups', () => {
  it('accepts choices within the rules, in the groups’ order', () => {
    const r = checkChoices([milk, syrup], ['car', 'oat', 'van']);
    expect('chosen' in r && r.chosen.map((c) => `${c.group}:${c.name}`)).toEqual([
      'Milk:Oat',
      'Syrup:Vanilla',
      'Syrup:Caramel',
    ]);
  });

  it('refuses too few, too many, unknown, repeated and unavailable choices', () => {
    expect(checkChoices([milk, syrup], [])).toEqual({ problem: 'too_few', groupId: 'milk' });
    expect(checkChoices([milk], ['full', 'oat'])).toEqual({ problem: 'too_many', groupId: 'milk' });
    expect(checkChoices([milk, syrup], ['full', 'van', 'car', 'haz'])).toEqual({
      problem: 'too_many',
      groupId: 'syrup',
    });
    expect(checkChoices([milk], ['full', 'x'])).toEqual({ problem: 'invalid' });
    expect(checkChoices([milk], ['full', 'full'])).toEqual({ problem: 'invalid' });
    expect(checkChoices([milk], ['soy'])).toEqual({ problem: 'not_active', groupId: 'milk' });
    // An item without groups takes no choices, and needs none.
    expect(checkChoices([], [])).toEqual({ chosen: [] });
  });

  it('checks the owner’s rules', () => {
    expect(groupRuleProblem(0, 1)).toBeNull();
    expect(groupRuleProblem(2, 1)).toBe('min_above_max');
    expect(groupRuleProblem(0, 0)).toBe('invalid');
    expect(groupRuleProblem(0, 21)).toBe('invalid');
  });
});

describe('VAT inside menu prices', () => {
  it('takes the VAT out of an inclusive total, rounded once', () => {
    expect(taxInside(m('145'), m('14')).toString()).toBe('17.81');
    expect(taxInside(m('100'), m('14')).toString()).toBe('12.28');
    expect(taxInside(m('100'), m('0')).toString()).toBe('0.00');
  });

  it('the total is the menu price when VAT is inside, and adds VAT when it is not', () => {
    const base = {
      lines: [m('100'), m('45')],
      discount: m('0'),
      type: 'takeaway' as const,
      taxRate: m('14'),
      serviceRate: m('12'),
    };
    expect(orderTotals({ ...base, pricesIncludeTax: true })).toMatchObject({
      total: m('145'),
      tax: m('17.81'),
    });
    expect(orderTotals(base)).toMatchObject({ total: m('165.30'), tax: m('20.30') });
    // Dine-in with service: the service is inside the total too.
    const dineIn = orderTotals({ ...base, type: 'dine_in', pricesIncludeTax: true });
    expect(dineIn).toMatchObject({ service: m('17.40'), total: m('162.40'), tax: m('19.94') });
  });
});

describe('recipes with choices', () => {
  const recipe = [
    { sizeId: null, productId: 'coffee', quantity: q('0.018') },
    { sizeId: null, productId: 'milk', quantity: q('0.200') },
    { sizeId: 'large', productId: 'coffee', quantity: q('0.027') },
    { sizeId: 'large', productId: 'milk', quantity: q('0.300') },
  ];
  const lines = new Map([
    [
      'oat',
      [{ choiceId: 'oat', productId: 'oat', quantity: q('0.200'), replacesProductId: 'milk' }],
    ],
    [
      'shot',
      [{ choiceId: 'shot', productId: 'coffee', quantity: q('0.009'), replacesProductId: null }],
    ],
  ]);

  it('a choice replaces a product or adds to it', () => {
    const unit = unitRecipe(recipe, null, ['oat', 'shot'], lines);
    expect(unit.map((l) => [l.productId, l.quantity.toString()])).toEqual([
      ['coffee', '0.027'],
      ['oat', '0.200'],
    ]);
  });

  it('a size keeps its own recipe, and the choice applies to it', () => {
    const unit = unitRecipe(recipe, 'large', ['oat'], lines);
    expect(unit.map((l) => [l.productId, l.quantity.toString()])).toEqual([
      ['coffee', '0.027'],
      ['oat', '0.200'],
    ]);
  });

  it('adds up what many lines use', () => {
    const use = totalUse([
      { recipe: unitRecipe(recipe, null, [], lines), quantity: 2 },
      { recipe: unitRecipe(recipe, null, ['oat'], lines), quantity: 1 },
    ]);
    expect(Object.fromEntries([...use].map(([k, v]) => [k, v.toString()]))).toEqual({
      coffee: '0.054',
      milk: '0.400',
      oat: '0.200',
    });
  });
});

describe('stations', () => {
  it('an order is ready once every line is made', () => {
    expect(statusAfterMade('new', [{ made: true }, { made: false }])).toBe('preparing');
    expect(statusAfterMade('preparing', [{ made: true }, { made: true }])).toBe('ready');
    expect(statusAfterMade('ready', [{ made: true }, { made: false }])).toBe('preparing');
    expect(statusAfterMade('new', [{ made: false }])).toBe('new');
    expect(statusAfterMade('ready', [{ made: false }])).toBe('preparing');
  });
});

describe('batches and counts', () => {
  it('a batch uses and makes in proportion, and costs what went in', () => {
    const { use, made } = batchUse(
      [{ productId: 'coffee', quantity: q('0.100') }],
      q('1'),
      q('2.5'),
    );
    expect(use.get('coffee')?.toString()).toBe('0.250');
    expect(made.toString()).toBe('2.500');
    expect(unitCostOf(m('225'), made).toString()).toBe('90.00');
    expect(unitCostOf(m('100'), q('3')).toString()).toBe('33.33');
  });

  it('a count’s gap is found − expected, valued at the unit cost', () => {
    expect(countGap(q('19.5'), q('19'), m('42.50'))).toEqual({
      gap: q('-0.5'),
      value: m('-21.25'),
    });
    expect(countGap(q('2'), q('2.25'), m('10')).value.toString()).toBe('2.50');
  });
});
