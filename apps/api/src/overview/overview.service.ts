/**
 * The owner's overview — one page that says how the business did today, over
 * the last seven days, or this month: sales (the till and the restaurant
 * together), what it cost, the team, the stock, and what is waiting for the
 * owner. Read only. Money is added up as Decimal, never as a float.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import type { Locale } from '@ufuq/i18n';
import { Decimal } from '@ufuq/money';

import {
  calendarDateIn,
  formatCalendarDate,
  instantAt,
  parseCalendarDate,
} from '../attendance/zoned-time.js';
import type { CalendarDate } from '../attendance/zoned-time.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { TenantScopedService, fieldError } from '../company-structure/tenant-scoped.service.js';
import { orderNet } from '../restaurant/sales-rules.js';
import { money, quantity } from '../supermarket/supermarket-rules.js';

import {
  addDays,
  attendanceRate,
  average,
  bucketOf,
  countChange,
  hourIn,
  percentChange,
  periodRange,
} from './overview-rules.js';
import type { OverviewPeriod } from './overview-rules.js';

export interface OverviewPayload {
  readonly period: OverviewPeriod;
  readonly from: string;
  readonly to: string;
  readonly today: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly previous: { readonly from: string; readonly to: string };
  /** Whether the business sells through 1to1OS at all (a till or a restaurant). */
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
    /** Sales less what was sold cost; null when some of it has no cost. */
    readonly profit: string | null;
    readonly profit_percent: number | null;
    readonly series: readonly { readonly key: string; readonly total: string }[];
  };
  readonly spending: {
    readonly bills: string;
    readonly bill_count: number;
    /** The month's net payroll, for a month that has one; null otherwise. */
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

interface SaleRow {
  readonly at: Date;
  readonly branchId: string;
  readonly total: Decimal;
  readonly invoice: boolean;
  /** Null when some of it has no cost. */
  readonly cost: Decimal | null;
  readonly lines: readonly {
    readonly key: string;
    readonly name: string;
    readonly qty: Decimal;
    readonly total: Decimal;
  }[];
}

const ZERO = money('0');

@Injectable()
export class OverviewService extends TenantScopedService {
  constructor(@Inject(PRISMA_CLIENT) prisma: PrismaClient) {
    super(prisma);
  }

  overview(
    ctx: AuthContext,
    period: OverviewPeriod,
    date: string | undefined,
    locale: Locale,
  ): Promise<OverviewPayload> {
    return this.tenant(ctx, async (tx) => {
      const company = await tx.company.findUniqueOrThrow({
        where: { id: ctx.companyId },
        select: { timezone: true, currency: true },
      });
      const zone = company.timezone;
      const today = calendarDateIn(new Date(), zone);
      const anchor = date === undefined ? today : parseCalendarDate(date);
      if (anchor === null) throw fieldError({ date: ['invalid'] });
      const range = periodRange(period, anchor);
      const start = (d: CalendarDate): Date => instantAt(d, 0, zone);
      const from = start(range.from);
      const to = start(addDays(range.to, 1));

      const now = await this.sales(tx, from, to, locale);
      const before = await this.sales(
        tx,
        start(range.previous.from),
        start(addDays(range.previous.to, 1)),
        locale,
      );

      // Sales: totals, the chart, the cost of what was sold.
      const sum = (rows: readonly SaleRow[]): Decimal =>
        rows.reduce((s, r) => s.add(r.total), ZERO);
      const total = sum(now);
      const previousTotal = sum(before);
      const invoices = now.filter((r) => r.invoice).length;
      const previousInvoices = before.filter((r) => r.invoice).length;
      const costed = now.every((r) => r.cost !== null);
      const cost = now.reduce((s, r) => s.add(r.cost ?? ZERO), ZERO);
      const profit = costed && now.length > 0 ? total.subtract(cost) : null;
      const series = new Map(range.buckets.map((k) => [k, ZERO]));
      for (const r of now) {
        const key = bucketOf(period, calendarDateIn(r.at, zone), hourIn(r.at, zone));
        series.set(key, (series.get(key) ?? ZERO).add(r.total));
      }
      const avgNow = average(total, invoices);
      const avgBefore = average(previousTotal, previousInvoices);

      // Best sellers, by money taken.
      const products = new Map<string, { name: string; qty: Decimal; total: Decimal }>();
      for (const r of now)
        for (const l of r.lines) {
          const p = products.get(l.key) ?? { name: l.name, qty: quantity('0'), total: ZERO };
          products.set(l.key, { name: p.name, qty: p.qty.add(l.qty), total: p.total.add(l.total) });
        }
      const top = [...products.values()]
        .filter((p) => p.total.isPositive())
        .sort((a, b) => b.total.compare(a.total))
        .slice(0, 5)
        .map((p) => ({ name: p.name, quantity: p.qty.toString(), total: p.total.toString() }));

      // Branches side by side.
      const branchRows = await tx.restaurantBranch.findMany({
        where: { archivedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      });
      const branches = branchRows
        .map((b) => ({
          id: b.id,
          name: b.name,
          total: sum(now.filter((r) => r.branchId === b.id)).toString(),
        }))
        .sort((a, b) => money(b.total).compare(money(a.total)));
      const sells =
        now.length + before.length > 0 ||
        (await tx.restaurantShift.count({ take: 1 })) > 0 ||
        branchRows.length > 0;

      // What it cost: suppliers' bills dated in the period, and the month's payroll.
      const bills = await tx.supplierBill.findMany({
        where: {
          billDate: { gte: dateOnly(range.from), lte: dateOnly(range.to) },
          status: { not: 'cancelled' },
        },
        select: { total: true },
      });
      const billTotal = bills.reduce((s, b) => s.add(money(b.total)), ZERO);
      const payrollRow =
        period === 'month'
          ? await tx.payrollPeriod.findUnique({
              where: {
                companyId_year_month: {
                  companyId: ctx.companyId,
                  year: range.from.year,
                  month: range.from.month,
                },
              },
              select: { totalNet: true },
            })
          : null;
      const payroll = payrollRow ? money(payrollRow.totalNet) : null;

      // The team.
      const employees = await tx.employee.count({ where: { status: 'active', deletedAt: null } });
      const attendance = await tx.attendanceRecord.groupBy({
        by: ['status'],
        where: { date: { gte: dateOnly(range.from), lte: dateOnly(range.to) } },
        _count: { _all: true },
      });
      const counts = Object.fromEntries(attendance.map((a) => [a.status, a._count._all]));

      // The stock.
      const stockRows = await tx.productStock.findMany({
        where: { product: { deletedAt: null, status: 'active', minStock: { gt: 0 } } },
        select: { productId: true, quantity: true, product: { select: { minStock: true } } },
      });
      const perProduct = new Map<string, { qty: Decimal; min: Decimal }>();
      for (const s of stockRows) {
        const p = perProduct.get(s.productId) ?? {
          qty: quantity('0'),
          min: quantity(s.product.minStock),
        };
        perProduct.set(s.productId, { qty: p.qty.add(quantity(s.quantity)), min: p.min });
      }
      const belowMinimum = [...perProduct.values()].filter((p) => p.qty.compare(p.min) < 0).length;
      const settings = await tx.supermarketSettings.findUnique({
        where: { companyId: ctx.companyId },
        select: { expiryWarningDays: true },
      });
      const warnUntil = dateOnly(addDays(today, settings?.expiryWarningDays ?? 3));
      const nearExpiry = await tx.stockLot.count({
        where: { remaining: { gt: 0 }, expiryDate: { lte: warnUntil } },
      });
      const writeOffs = await tx.stockLotMove.findMany({
        where: { kind: 'written_off', createdAt: { gte: from, lt: to } },
        select: { quantity: true, lot: { select: { unitCost: true } } },
      });
      const waste = writeOffs.reduce(
        (s, w) =>
          s.add(
            money(w.lot.unitCost)
              .rescale(6)
              .multiply(quantity(w.quantity).abs(), 'none')
              .rescale(2, 'nearest'),
          ),
        ZERO,
      );

      // What is waiting for the owner.
      const requests = await tx.request.count({ where: { status: 'pending' } });
      const shifts = await tx.restaurantShift.findMany({
        where: { closedAt: { gte: from, lt: to }, countedCash: { not: null } },
        select: { expectedCash: true, countedCash: true },
      });
      const differences = shifts
        .map((s) => money(s.countedCash ?? '0').subtract(money(s.expectedCash ?? '0')))
        .filter((d) => !d.isZero());
      const overdueTasks = await tx.task.count({
        where: {
          deletedAt: null,
          status: { in: ['not_started', 'in_progress', 'on_hold'] },
          deadline: { lt: dateOnly(today) },
        },
      });
      const lateDeliveries = await tx.purchaseOrder.count({
        where: {
          status: { in: ['approved', 'partially_received'] },
          expectedOn: { lt: dateOnly(today) },
        },
      });

      return {
        period,
        from: formatCalendarDate(range.from),
        to: formatCalendarDate(range.to),
        today: formatCalendarDate(today),
        currency: company.currency,
        time_zone: zone,
        previous: {
          from: formatCalendarDate(range.previous.from),
          to: formatCalendarDate(range.previous.to),
        },
        sells,
        sales: {
          total: total.toString(),
          previous_total: previousTotal.toString(),
          change_percent: percentChange(total, previousTotal),
          invoices,
          previous_invoices: previousInvoices,
          invoices_change_percent: countChange(invoices, previousInvoices),
          average: avgNow,
          average_change_percent: percentChange(money(avgNow), money(avgBefore)),
          profit: profit === null ? null : profit.toString(),
          profit_percent:
            profit === null || !total.isPositive()
              ? null
              : Number(
                  profit
                    .rescale(6)
                    .multiply(Decimal.parse('100', 0), 'none')
                    .divide(total, 'nearest')
                    .rescale(0, 'nearest')
                    .toString(),
                ),
          series: [...series.entries()].map(([key, value]) => ({ key, total: value.toString() })),
        },
        spending: {
          bills: billTotal.toString(),
          bill_count: bills.length,
          payroll: payroll === null ? null : payroll.toString(),
          total: billTotal.add(payroll ?? ZERO).toString(),
        },
        team: {
          employees,
          attendance_rate: attendanceRate(counts),
          late: counts['late'] ?? 0,
          absent: counts['absent'] ?? 0,
          leave_days: counts['on_leave'] ?? 0,
        },
        stock: { below_minimum: belowMinimum, near_expiry: nearExpiry, waste: waste.toString() },
        attention: {
          requests,
          tills_with_difference: differences.length,
          cash_difference: differences.reduce((s, d) => s.add(d), ZERO).toString(),
          overdue_tasks: overdueTasks,
          late_deliveries: lateDeliveries,
        },
        top,
        branches,
      };
    });
  }

  /** Every sale between two instants: the till's (returns count against) and the restaurant's. */
  private async sales(tx: TenantClient, from: Date, to: Date, locale: Locale): Promise<SaleRow[]> {
    const store = await tx.storeSale.findMany({
      where: { createdAt: { gte: from, lt: to }, status: 'completed' },
      select: {
        createdAt: true,
        branchId: true,
        kind: true,
        total: true,
        lines: {
          select: {
            productId: true,
            nameAr: true,
            nameEn: true,
            quantity: true,
            lineTotal: true,
            unitCost: true,
          },
        },
      },
    });
    const orders = await tx.restaurantOrder.findMany({
      where: { createdAt: { gte: from, lt: to }, status: { not: 'cancelled' } },
      select: {
        createdAt: true,
        branchId: true,
        total: true,
        tax: true,
        service: true,
        deliveryFee: true,
        cost: true,
        items: { select: { name: true, sizeName: true, quantity: true, lineTotal: true } },
      },
    });
    const rows: SaleRow[] = [];
    for (const s of store) {
      const back = s.kind === 'return';
      const sign = (v: Decimal): Decimal => (back ? v.negate() : v);
      let cost: Decimal | null = ZERO;
      for (const l of s.lines) {
        if (l.unitCost === null || cost === null) {
          cost = null;
          continue;
        }
        cost = cost.add(
          money(l.unitCost).rescale(6).multiply(quantity(l.quantity), 'none').rescale(2, 'nearest'),
        );
      }
      rows.push({
        at: s.createdAt,
        branchId: s.branchId,
        total: sign(money(s.total)),
        invoice: !back,
        cost: cost === null ? null : sign(cost),
        lines: s.lines.map((l) => ({
          key: `p:${l.productId}`,
          name: locale === 'ar' ? l.nameAr : l.nameEn,
          qty: back ? quantity(l.quantity).negate() : quantity(l.quantity),
          total: sign(money(l.lineTotal)),
        })),
      });
    }
    for (const o of orders) {
      rows.push({
        at: o.createdAt,
        branchId: o.branchId,
        total: orderNet({
          total: money(o.total),
          tax: money(o.tax),
          service: money(o.service),
          deliveryFee: money(o.deliveryFee),
        }),
        invoice: true,
        cost: o.cost === null ? null : money(o.cost),
        lines: o.items.map((i) => {
          const name = i.sizeName ? `${i.name} (${i.sizeName})` : i.name;
          return {
            key: `m:${name}`,
            name,
            qty: quantity(String(i.quantity)),
            total: money(i.lineTotal),
          };
        }),
      });
    }
    return rows;
  }
}

/** A calendar day as the Date a `@db.Date` column compares with. */
function dateOnly(d: CalendarDate): Date {
  return new Date(Date.UTC(d.year, d.month - 1, d.day));
}
