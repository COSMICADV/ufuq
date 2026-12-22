import { describe, expect, it } from 'vitest';

import {
  cardIsFull,
  giveBackOf,
  rewardProblem,
  stampsAfter,
  stampsEarned,
} from './loyalty-rules.js';

describe('stamp card rules', () => {
  it('earns a stamp per qualifying unit, less the free one', () => {
    const lines = [
      { qualifies: true, quantity: 2 },
      { qualifies: false, quantity: 3 },
      { qualifies: true, quantity: 1 },
    ];
    expect(stampsEarned(lines, 0)).toBe(3);
    expect(stampsEarned(lines, 1)).toBe(2);
    expect(stampsEarned([{ qualifies: true, quantity: 1 }], 1)).toBe(0);
    expect(stampsEarned([], 0)).toBe(0);
  });

  it('a card is full at the number needed, and carries over', () => {
    expect(cardIsFull(9, 10)).toBe(false);
    expect(cardIsFull(10, 10)).toBe(true);
    expect(cardIsFull(12, 10)).toBe(true);
    expect(cardIsFull(5, 1)).toBe(false);
  });

  it('a cancelled order gives back what it earned and used, once', () => {
    expect(giveBackOf([{ kind: 'earn', stamps: 3 }])).toBe(-3);
    expect(
      giveBackOf([
        { kind: 'redeem', stamps: -10 },
        { kind: 'earn', stamps: 1 },
      ]),
    ).toBe(9);
    expect(
      giveBackOf([
        { kind: 'earn', stamps: 3 },
        { kind: 'cancel', stamps: -3 },
      ]),
    ).toBe(0);
    expect(stampsAfter(2, -3)).toBe(0);
    expect(stampsAfter(2, 9)).toBe(11);
  });

  it('names why a free item cannot be given', () => {
    const ok = {
      hasCustomer: true,
      programActive: true,
      lineExists: true,
      lineQualifies: true,
      stamps: 10,
      needed: 10,
    };
    expect(rewardProblem(ok)).toBeNull();
    expect(rewardProblem({ ...ok, hasCustomer: false })).toBe('required');
    expect(rewardProblem({ ...ok, programActive: false })).toBe('not_allowed');
    expect(rewardProblem({ ...ok, lineExists: false })).toBe('invalid');
    expect(rewardProblem({ ...ok, lineQualifies: false })).toBe('not_allowed');
    expect(rewardProblem({ ...ok, stamps: 9 })).toBe('too_few');
  });
});
