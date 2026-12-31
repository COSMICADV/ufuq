/**
 * The owner's overview — the arithmetic that does not touch the database:
 * which days a period covers, which period it is compared with, which bar of
 * the chart a sale falls in, and how two totals compare. Money stays Decimal.
 */

import { Decimal } from '@ufuq/money';

import { eachDay, formatCalendarDate } from '../attendance/zoned-time.js';
import type { CalendarDate } from '../attendance/zoned-time.js';

export const OVERVIEW_PERIODS = ['day', 'week', 'month'] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

export interface PeriodRange {
  /** First and last day, both included. */
  readonly from: CalendarDate;
  readonly to: CalendarDate;
  /** The period it is compared with. */
  readonly previous: { readonly from: CalendarDate; readonly to: CalendarDate };
  /** The chart's bars: the hours of the day, or the days of the week or month. */
  readonly buckets: readonly string[];
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  const t = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));

/**
 * The days a period covers, ending on (or containing) `anchor`.
 *   - day: that day, compared with the same weekday a week before;
 *   - week: the seven days ending on it, compared with the seven before;
 *   - month: its calendar month, compared with the month before.
 */
export function periodRange(period: OverviewPeriod, anchor: CalendarDate): PeriodRange {
  if (period === 'day') {
    const before = addDays(anchor, -7);
    return { from: anchor, to: anchor, previous: { from: before, to: before }, buckets: HOURS };
  }
  if (period === 'week') {
    const from = addDays(anchor, -6);
    return {
      from,
      to: anchor,
      previous: { from: addDays(anchor, -13), to: addDays(anchor, -7) },
      buckets: eachDay(from, anchor).map(formatCalendarDate),
    };
  }
  const from = { year: anchor.year, month: anchor.month, day: 1 };
  const to = { ...from, day: lastDayOfMonth(anchor.year, anchor.month) };
  const prevMonth = anchor.month === 1 ? 12 : anchor.month - 1;
  const prevYear = anchor.month === 1 ? anchor.year - 1 : anchor.year;
  return {
    from,
    to,
    previous: {
      from: { year: prevYear, month: prevMonth, day: 1 },
      to: { year: prevYear, month: prevMonth, day: lastDayOfMonth(prevYear, prevMonth) },
    },
    buckets: eachDay(from, to).map(formatCalendarDate),
  };
}

/** The local hour ("00"–"23") of an instant in the company's time zone. */
export function hourIn(instant: Date, timeZone: string): string {
  const h = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(instant);
  return h.padStart(2, '0').slice(-2);
}

/** Which bar a sale at `day` (and `hour`, for a day period) belongs to. */
export function bucketOf(period: OverviewPeriod, day: CalendarDate, hour: string): string {
  return period === 'day' ? hour : formatCalendarDate(day);
}

/** The change from `before` to `now`, in whole percent; null when there was nothing before. */
export function percentChange(now: Decimal, before: Decimal): number | null {
  if (!before.isPositive()) return null;
  const pct = now
    .subtract(before)
    .rescale(6)
    .multiply(Decimal.parse('100', 0), 'none')
    .divide(before, 'nearest')
    .rescale(0, 'nearest');
  return Number(pct.toString());
}

/** The change from one count to another, in whole percent; null when there was none before. */
export function countChange(now: number, before: number): number | null {
  return before === 0
    ? null
    : percentChange(Decimal.parse(String(now), 0), Decimal.parse(String(before), 0));
}

/** Total divided by count, to the piastre; "0.00" for nothing. */
export function average(total: Decimal, count: number): string {
  if (count === 0) return '0.00';
  return total
    .divide(Decimal.parse(String(count), 0), 'nearest')
    .rescale(2, 'nearest')
    .toString();
}

/**
 * Attendance rate in whole percent: days worked (on time, late or half) out
 * of the days someone was expected (those plus absences). Leave, holidays,
 * weekends and days not yet decided do not count either way.
 */
export function attendanceRate(counts: Readonly<Record<string, number>>): number | null {
  const worked = (counts['present'] ?? 0) + (counts['late'] ?? 0) + (counts['half_day'] ?? 0);
  const expected = worked + (counts['absent'] ?? 0);
  if (expected === 0) return null;
  return Number(
    Decimal.parse(String(worked * 100), 0)
      .rescale(6)
      .divide(Decimal.parse(String(expected), 0), 'nearest')
      .rescale(0, 'nearest')
      .toString(),
  );
}
