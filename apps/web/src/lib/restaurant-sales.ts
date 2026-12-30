/**
 * 1to1OS Business — restaurants and cafes: the owner's sales report, as the
 * API gives it (GET /restaurant/sales). Every sum is the server's; the screen
 * only draws them. Day arithmetic here is on `YYYY-MM-DD` strings, never on
 * money.
 */
import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

export interface SalesBucket {
  readonly key: string;
  readonly orders: number;
  readonly net_sales: string;
  readonly share_percent: string | null;
}

export interface SalesReport {
  readonly from: string;
  readonly to: string;
  readonly branch_id: string | null;
  readonly currency: string;
  readonly time_zone: string;
  readonly today: string;
  readonly totals: {
    readonly orders: number;
    readonly net_sales: string;
    readonly discounts: string;
    readonly tax: string;
    readonly service: string;
    readonly delivery_fees: string;
    readonly total: string;
    readonly average_order: string;
    readonly cost: string | null;
    readonly margin_percent: string | null;
    readonly cancelled_orders: number;
    readonly cancelled_total: string;
  };
  readonly by_day: readonly SalesBucket[];
  readonly by_hour: readonly SalesBucket[];
  readonly by_type: readonly SalesBucket[];
  readonly by_channel: readonly SalesBucket[];
  readonly by_branch: readonly SalesBucket[];
  readonly apps?: readonly {
    readonly app_id: string;
    readonly orders: number;
    readonly total: string;
    readonly commission: string;
    readonly net: string;
  }[];
  readonly products: readonly {
    readonly key: string;
    readonly name: string;
    readonly size_name: string | null;
    readonly category_id: string | null;
    readonly units: number;
    readonly net_sales: string;
    readonly share_percent: string | null;
    readonly cost: string | null;
    readonly margin_percent: string | null;
  }[];
  readonly categories: readonly {
    readonly category_id: string | null;
    readonly units: number;
    readonly net_sales: string;
    readonly share_percent: string | null;
  }[];
  readonly methods: readonly {
    readonly method_id: string;
    readonly kind: string;
    readonly payments: string;
    readonly refunds: string;
    readonly net: string;
    readonly tips: string;
    readonly count: number;
  }[];
  readonly previous: {
    readonly from: string;
    readonly to: string;
    readonly orders: number;
    readonly net_sales: string;
  };
  readonly change: { readonly orders: string | null; readonly net_sales: string | null };
  readonly names: {
    readonly branches: readonly { readonly id: string; readonly name: string }[];
    readonly categories: readonly { readonly id: string; readonly name: string }[];
    readonly methods: readonly { readonly id: string; readonly name: string }[];
    readonly apps?: readonly { readonly id: string; readonly name: string }[];
  };
}

export function loadSales(
  locale: Locale,
  range: { from: string; to: string; branchId: string | null },
  signal?: AbortSignal,
): Promise<SalesReport> {
  return fetchOne<SalesReport>('/restaurant/sales', {
    locale,
    ...(signal ? { signal } : {}),
    query: {
      from: range.from,
      to: range.to,
      ...(range.branchId ? { branch_id: range.branchId } : {}),
    },
  });
}

/** A day `n` days after (or before, when negative) another, both `YYYY-MM-DD`. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + n));
  return next.toISOString().slice(0, 10);
}

export type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'thirty';
export const PRESETS: readonly Preset[] = ['today', 'yesterday', 'week', 'thirty', 'month'];

/** The days a quick choice stands for, counted back from today. */
export function presetRange(preset: Preset, today: string): { from: string; to: string } {
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case 'week':
      return { from: addDays(today, -6), to: today };
    case 'thirty':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

/** Which quick choice a range is, if any (so its button shows as chosen). */
export function presetOf(range: { from: string; to: string }, today: string): Preset | null {
  return (
    PRESETS.find((p) => {
      const r = presetRange(p, today);
      return r.from === range.from && r.to === range.to;
    }) ?? null
  );
}

/** How tall a bar is, 0–100, against the tallest; for drawing only. */
export function barShare(value: string, max: string): number {
  const v = Number(value);
  const top = Number(max);
  if (!(top > 0) || !(v > 0)) return 0;
  return Math.max(2, Math.min(100, Math.trunc((v / top) * 100)));
}

/** The largest net sales among the buckets, as the API wrote it. */
export function largest(buckets: readonly { readonly net_sales: string }[]): string {
  let best = '0';
  for (const b of buckets) if (Number(b.net_sales) > Number(best)) best = b.net_sales;
  return best;
}
