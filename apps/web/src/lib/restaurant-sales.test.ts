import { describe, expect, it } from 'vitest';

import { addDays, barShare, largest, presetOf, presetRange } from './restaurant-sales';

describe('restaurant sales report helpers', () => {
  it('counts quick ranges back from today, across month and year ends', () => {
    expect(presetRange('today', '2026-12-24')).toEqual({ from: '2026-12-24', to: '2026-12-24' });
    expect(presetRange('yesterday', '2027-01-01')).toEqual({
      from: '2026-12-31',
      to: '2026-12-31',
    });
    expect(presetRange('week', '2026-03-03')).toEqual({ from: '2026-02-25', to: '2026-03-03' });
    expect(presetRange('month', '2026-12-24')).toEqual({ from: '2026-12-01', to: '2026-12-24' });
    expect(presetOf({ from: '2026-11-25', to: '2026-12-24' }, '2026-12-24')).toBe('thirty');
    expect(presetOf({ from: '2026-11-20', to: '2026-12-24' }, '2026-12-24')).toBeNull();
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('sizes bars against the tallest, with a sliver for small non-zero values', () => {
    expect(largest([{ net_sales: '10.00' }, { net_sales: '250.50' }, { net_sales: '0.00' }])).toBe(
      '250.50',
    );
    expect(barShare('250.50', '250.50')).toBe(100);
    expect(barShare('0.00', '250.50')).toBe(0);
    expect(barShare('1.00', '250.50')).toBe(2);
    expect(barShare('5.00', '0')).toBe(0);
  });
});
