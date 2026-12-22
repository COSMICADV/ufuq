import { describe, expect, it } from 'vitest';

import { freeLineChoices, stampsToEarn, stampText } from './regulars';

describe('regulars', () => {
  const program = { active: true, item_ids: ['latte', 'flat'] };
  it('offers only lines whose item is on the card', () => {
    const lines = [{ itemId: 'croissant' }, { itemId: 'latte' }, { itemId: 'flat' }];
    expect(freeLineChoices(lines, program)).toEqual([1, 2]);
    expect(freeLineChoices(lines, { ...program, active: false })).toEqual([]);
    expect(freeLineChoices(lines, null)).toEqual([]);
  });

  it('counts the stamps an order earns, less the free unit', () => {
    const lines = [
      { itemId: 'latte', quantity: 2 },
      { itemId: 'croissant', quantity: 3 },
    ];
    expect(stampsToEarn(lines, program, 0)).toBe(2);
    expect(stampsToEarn(lines, program, 1)).toBe(1);
    expect(stampsToEarn(lines, null, 0)).toBe(0);
  });

  it('shows stamps against the number needed', () => {
    expect(stampText({ stamps: 7, needed: 10 })).toBe('7 / 10');
    expect(stampText({ stamps: 3, needed: null })).toBe('3');
  });
});
