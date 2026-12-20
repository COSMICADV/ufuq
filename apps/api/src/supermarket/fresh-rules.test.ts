import { describe, expect, it } from 'vitest';

import {
  addDays,
  ean13CheckDigit,
  effectivePrice,
  expiryState,
  labelWeight,
  markedDown,
  parseScaleLabel,
  putBackToLots,
  scaleLabelCode,
  takeFromLots,
} from './fresh-rules.js';
import { money, quantity } from './supermarket-rules.js';

describe('scale labels', () => {
  it('reads the item code and price of a valid label', () => {
    const code = scaleLabelCode('21', '12345', money('12.50'));
    expect(code).toBe('2112345012506');
    const label = parseScaleLabel(code, '21');
    expect(label?.scaleCode).toBe('12345');
    expect(label?.price.toString()).toBe('12.50');
  });

  it('refuses another prefix, a wrong check digit and other barcodes', () => {
    expect(parseScaleLabel('2112345012507', '22')).toBeNull();
    expect(parseScaleLabel('2112345012508', '21')).toBeNull();
    expect(parseScaleLabel('6221234567890', '21')).toBeNull();
    expect(ean13CheckDigit('622123456789')).toBe(1);
  });

  it('finds the weight that gives the label price back exactly', () => {
    const w = labelWeight(money('15.18'), money('47.30'));
    expect(w?.matches).toBe(true);
    expect(w?.quantity.toString()).toBe('0.321');
  });

  it('flags a label printed at another price', () => {
    const w = labelWeight(money('12.53'), money('250.00'));
    expect(w?.matches).toBe(false);
    expect(w?.quantity.toString()).toBe('0.050');
  });
});

describe('lots', () => {
  const lots = [
    { id: 'b', expiryDate: '2027-01-10', remaining: quantity('5') },
    { id: 'a', expiryDate: '2027-01-05', remaining: quantity('3') },
  ];

  it('takes stock in no lot first, then first expiry first', () => {
    expect(takeFromLots(quantity('10'), lots, quantity('1'))).toEqual([]);
    const takes = takeFromLots(quantity('10'), lots, quantity('6'));
    expect(takes.map((t) => [t.lotId, t.quantity.toString()])).toEqual([
      ['a', '3.000'],
      ['b', '1.000'],
    ]);
  });

  it('takes no more than the lots hold', () => {
    const takes = takeFromLots(quantity('8'), lots, quantity('20'));
    expect(takes.map((t) => t.quantity.toString())).toEqual(['3.000', '5.000']);
  });

  it('puts back into the latest expiry first, never beyond what was taken', () => {
    const back = putBackToLots(
      [
        { lotId: 'a', expiryDate: '2027-01-05', held: quantity('3') },
        { lotId: 'b', expiryDate: '2027-01-10', held: quantity('2') },
      ],
      quantity('4'),
    );
    expect(back.map((t) => [t.lotId, t.quantity.toString()])).toEqual([
      ['b', '2.000'],
      ['a', '2.000'],
    ]);
  });

  it('says when a lot is expired or expiring soon', () => {
    expect(expiryState('2026-12-19', '2026-12-20', 3)).toBe('expired');
    expect(expiryState('2026-12-20', '2026-12-20', 3)).toBe('soon');
    expect(expiryState('2026-12-23', '2026-12-20', 3)).toBe('soon');
    expect(expiryState('2026-12-24', '2026-12-20', 3)).toBe('ok');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('marks a price down to the piastre', () => {
    expect(markedDown(money('19.99'), 30).toString()).toBe('13.99');
  });
});

describe('effectivePrice', () => {
  const at = new Date('2026-12-20T10:00:00Z');
  const row = (over: Partial<Parameters<typeof effectivePrice>[1][number]>) => ({
    id: 'x',
    productId: 'p',
    branchId: null,
    kind: 'price' as const,
    price: money('9.00'),
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: null,
    ...over,
  });

  it('uses the base price with nothing else', () => {
    expect(effectivePrice(money('10.00'), [], 'b1', at).source).toBe('base');
  });

  it('prefers markdown, then branch, then all branches; latest start within a kind', () => {
    const rows = [
      row({ id: 'all' }),
      row({ id: 'branch-old', branchId: 'b1', price: money('8.50') }),
      row({
        id: 'branch-new',
        branchId: 'b1',
        price: money('8.00'),
        startsAt: new Date('2026-12-10T00:00:00Z'),
      }),
      row({ id: 'other', branchId: 'b2', price: money('1.00') }),
    ];
    expect(effectivePrice(money('10.00'), rows, 'b1', at).priceId).toBe('branch-new');
    expect(effectivePrice(money('10.00'), rows, 'b2', at).priceId).toBe('other');
    expect(effectivePrice(money('10.00'), rows, 'b3', at).source).toBe('all_branches');
    const md = row({
      id: 'md',
      branchId: 'b1',
      kind: 'markdown',
      price: money('5.00'),
      endsAt: new Date('2026-12-21T00:00:00Z'),
    });
    expect(effectivePrice(money('10.00'), [...rows, md], 'b1', at).source).toBe('markdown');
    expect(
      effectivePrice(money('10.00'), [...rows, { ...md, spent: true }], 'b1', at).priceId,
    ).toBe('branch-new');
  });

  it('ignores prices not yet started or already ended', () => {
    const rows = [
      row({ id: 'future', startsAt: new Date('2026-12-21T00:00:00Z') }),
      row({ id: 'ended', endsAt: new Date('2026-12-20T09:00:00Z') }),
    ];
    expect(effectivePrice(money('10.00'), rows, 'b1', at).source).toBe('base');
  });
});
