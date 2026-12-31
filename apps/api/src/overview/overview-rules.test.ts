import { describe, expect, it } from 'vitest';
import { Decimal } from '@ufuq/money';

import { formatCalendarDate } from '../attendance/zoned-time.js';

import { attendanceRate, average, hourIn, percentChange, periodRange } from './overview-rules.js';

const d = (s: string) => {
  const [year, month, day] = s.split('-').map(Number) as [number, number, number];
  return { year, month, day };
};
const m = (s: string) => Decimal.parse(s, 2);

describe('periodRange', () => {
  it('compares a day with the same weekday a week before, hour by hour', () => {
    const r = periodRange('day', d('2026-12-31'));
    expect(formatCalendarDate(r.from)).toBe('2026-12-31');
    expect(formatCalendarDate(r.previous.from)).toBe('2026-12-24');
    expect(r.buckets).toHaveLength(24);
    expect(r.buckets[9]).toBe('09');
  });

  it('takes the seven days ending on the day, and the seven before', () => {
    const r = periodRange('week', d('2026-12-31'));
    expect(formatCalendarDate(r.from)).toBe('2026-12-25');
    expect(formatCalendarDate(r.previous.from)).toBe('2026-12-18');
    expect(formatCalendarDate(r.previous.to)).toBe('2026-12-24');
    expect(r.buckets).toEqual([
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
  });

  it('takes the whole calendar month, and the month before across a new year', () => {
    const r = periodRange('month', d('2027-01-15'));
    expect(formatCalendarDate(r.from)).toBe('2027-01-01');
    expect(formatCalendarDate(r.to)).toBe('2027-01-31');
    expect(formatCalendarDate(r.previous.from)).toBe('2026-12-01');
    expect(formatCalendarDate(r.previous.to)).toBe('2026-12-31');
    expect(r.buckets).toHaveLength(31);
    expect(periodRange('month', d('2028-02-10')).buckets).toHaveLength(29);
  });
});

describe('the numbers', () => {
  it('reads the hour in the company time zone', () => {
    expect(hourIn(new Date('2026-12-31T08:30:00Z'), 'Africa/Cairo')).toBe('10');
    expect(hourIn(new Date('2026-12-31T22:30:00Z'), 'Africa/Cairo')).toBe('00');
  });

  it('gives the change in whole percent, or nothing when there was nothing before', () => {
    expect(percentChange(m('108.00'), m('100.00'))).toBe(8);
    expect(percentChange(m('90.00'), m('100.00'))).toBe(-10);
    expect(percentChange(m('50.00'), m('0.00'))).toBeNull();
  });

  it('averages to the piastre', () => {
    expect(average(m('100.00'), 3)).toBe('33.33');
    expect(average(m('100.00'), 0)).toBe('0.00');
  });

  it('counts late and half days as worked, and leaves out leave and holidays', () => {
    expect(attendanceRate({ present: 7, late: 1, half_day: 1, absent: 1, on_leave: 5 })).toBe(90);
    expect(attendanceRate({ on_leave: 3, holiday: 2 })).toBeNull();
  });
});

describe('counts', () => {
  it('compares invoice counts in whole percent', async () => {
    const { countChange } = await import('./overview-rules.js');
    expect(countChange(12, 10)).toBe(20);
    expect(countChange(5, 0)).toBeNull();
  });
});
