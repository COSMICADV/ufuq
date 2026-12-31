/**
 * The owner's overview (GET /overview): today, the last 7 days, or a month.
 * Money arrives as strings and is only formatted here, never added up.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

export const OVERVIEW_PERIODS = ['day', 'week', 'month'] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

export interface Overview {
  readonly period: OverviewPeriod;
  readonly from: string;
  readonly to: string;
  readonly today: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly previous: { readonly from: string; readonly to: string };
  readonly sells: boolean;
  readonly sales: {
    readonly total: string;
    readonly previous_total: string;
    readonly change_percent: number | null;
    readonly invoices: number;
    readonly previous_invoices: number;
    readonly invoices_change_percent: number | null;
    readonly average: string;
    readonly average_change_percent: number | null;
    readonly profit: string | null;
    readonly profit_percent: number | null;
    readonly series: readonly { readonly key: string; readonly total: string }[];
  };
  readonly spending: {
    readonly bills: string;
    readonly bill_count: number;
    readonly payroll: string | null;
    readonly total: string;
  };
  readonly team: {
    readonly employees: number;
    readonly attendance_rate: number | null;
    readonly late: number;
    readonly absent: number;
    readonly leave_days: number;
  };
  readonly stock: {
    readonly below_minimum: number;
    readonly near_expiry: number;
    readonly waste: string;
  };
  readonly attention: {
    readonly requests: number;
    readonly tills_with_difference: number;
    readonly cash_difference: string;
    readonly overdue_tasks: number;
    readonly late_deliveries: number;
  };
  readonly top: readonly {
    readonly name: string;
    readonly quantity: string;
    readonly total: string;
  }[];
  readonly branches: readonly {
    readonly id: string;
    readonly name: string;
    readonly total: string;
  }[];
}

export function loadOverview(
  locale: Locale,
  period: OverviewPeriod,
  date: string | null,
  signal?: AbortSignal,
): Promise<Overview> {
  const query = new URLSearchParams({ period, ...(date ? { date } : {}) });
  return fetchOne<Overview>(`/overview?${query.toString()}`, {
    locale,
    ...(signal ? { signal } : {}),
  });
}

/** A `YYYY-MM-DD` day moved by whole days (calendar arithmetic, no time zone). */
export function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The day to ask for to see the period before (-1) or after (+1) the one shown. */
export function neighbour(
  period: OverviewPeriod,
  shown: Pick<Overview, 'from' | 'to'>,
  step: -1 | 1,
): string {
  if (period === 'day') return shiftDay(shown.from, step);
  if (period === 'week') return shiftDay(shown.to, step * 7);
  return step < 0 ? shiftDay(shown.from, -1) : shiftDay(shown.to, 1);
}

/** The bar heights as fractions of the tallest, and which one is the best. */
export function barShape(values: readonly string[]): {
  readonly heights: number[];
  readonly best: number;
} {
  const nums = values.map(Number);
  const max = Math.max(0, ...nums);
  const best = max > 0 ? nums.indexOf(max) : -1;
  return { heights: nums.map((n) => (max > 0 ? Math.max(0, n) / max : 0)), best };
}
