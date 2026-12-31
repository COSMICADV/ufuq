import { describe, expect, it } from 'vitest';

import { barShape, neighbour, shiftDay } from './overview';

describe('the overview periods', () => {
  it('moves a day across a month and a year', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('steps to the day, week or month before and after', () => {
    expect(neighbour('day', { from: '2026-12-31', to: '2026-12-31' }, -1)).toBe('2026-12-30');
    expect(neighbour('week', { from: '2026-12-25', to: '2026-12-31' }, -1)).toBe('2026-12-24');
    expect(neighbour('month', { from: '2026-12-01', to: '2026-12-31' }, -1)).toBe('2026-11-30');
    expect(neighbour('month', { from: '2026-11-01', to: '2026-11-30' }, 1)).toBe('2026-12-01');
  });

  it('draws bars against the tallest and marks the best', () => {
    expect(barShape(['50.00', '100.00', '0.00'])).toEqual({ heights: [0.5, 1, 0], best: 1 });
    expect(barShape(['0.00', '0.00'])).toEqual({ heights: [0, 0], best: -1 });
  });
});
