/**
 * 1to1OS Business — restaurants and cafes: the owner's sales report. Net
 * sales, orders and the average order for any range of days, against the
 * same number of days before it; and the same sales by day, hour, kind of
 * order, branch, product, category and payment method. The sums are in
 * sales-rules.ts.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import {
  calendarDateIn,
  daysBetween,
  eachDay,
  formatCalendarDate,
  instantAt,
  parseCalendarDate,
} from '../attendance/zoned-time.js';
import type { CalendarDate } from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import { requireOwner, resolveAccess } from './restaurant-access.js';
import { money } from './restaurant-rules.js';
import type { SalesQueryDto } from './restaurant.dto.js';
import { changePercent, hourIn, MAX_REPORT_DAYS, orderNet, summarize } from './sales-rules.js';
import type { SalesOrderRow, SalesPaymentRow, SalesSummary } from './sales-rules.js';

export interface SalesReportPayload extends SalesSummary {
  readonly from: string;
  readonly to: string;
  readonly branch_id: string | null;
  readonly currency: string;
  readonly time_zone: string;
  readonly today: string;
  /** The same number of days just before, for the comparison. */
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
    readonly apps: readonly { readonly id: string; readonly name: string }[];
  };
}

function shift(date: CalendarDate, days: number): CalendarDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

@Injectable()
export class RestaurantSalesService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  report(ctx: AuthContext, query: SalesQueryDto): Promise<SalesReportPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const company = await tx.company.findUniqueOrThrow({
        where: { id: ctx.companyId },
        select: { timezone: true, currency: true },
      });
      const zone = company.timezone;
      const today = calendarDateIn(new Date(), zone);
      const fromDate = query.from ? parseCalendarDate(query.from) : today;
      const toDate = query.to ? parseCalendarDate(query.to) : today;
      if (!fromDate) throw fieldError({ from: ['invalid'] });
      if (!toDate) throw fieldError({ to: ['invalid'] });
      const length = daysBetween(fromDate, toDate) + 1;
      if (length < 1) throw fieldError({ to: ['invalid'] });
      if (length > MAX_REPORT_DAYS) throw fieldError({ to: ['too_long'] });
      if (query.branch_id) {
        const branch = await tx.restaurantBranch.findFirst({
          where: { id: query.branch_id },
          select: { id: true },
        });
        if (!branch) throw notFound();
      }
      const branch = query.branch_id ? { branchId: query.branch_id } : {};

      const days = eachDay(fromDate, toDate).map(formatCalendarDate);
      const from = instantAt(fromDate, 0, zone);
      const to = instantAt(shift(toDate, 1), 0, zone);
      const orders = await this.orders(tx, branch, from, to, zone);
      const payments = await tx.restaurantOrderPayment.findMany({
        where: { createdAt: { gte: from, lt: to }, order: branch },
        select: { methodId: true, methodKind: true, type: true, amount: true, tip: true },
      });
      const summary = summarize(
        orders,
        payments.map(
          (p): SalesPaymentRow => ({
            methodId: p.methodId,
            kind: p.methodKind,
            type: p.type,
            amount: money(p.amount),
            tip: money(p.tip),
          }),
        ),
        days,
      );

      // The days just before, as many as asked for.
      const prevFrom = shift(fromDate, -length);
      const prevTo = shift(fromDate, -1);
      const before = await tx.restaurantOrder.findMany({
        where: {
          ...branch,
          createdAt: { gte: instantAt(prevFrom, 0, zone), lt: from },
          status: { not: 'cancelled' },
        },
        select: { total: true, tax: true, service: true, deliveryFee: true },
      });
      let beforeNet = money('0');
      for (const o of before)
        beforeNet = beforeNet.add(
          orderNet({
            total: money(o.total),
            tax: money(o.tax),
            service: money(o.service),
            deliveryFee: money(o.deliveryFee),
          }),
        );

      const [branches, categories, methods, apps] = await Promise.all([
        tx.restaurantBranch.findMany({
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        }),
        tx.menuCategory.findMany({ select: { id: true, name: true } }),
        tx.restaurantPaymentMethod.findMany({ select: { id: true, name: true } }),
        tx.deliveryApp.findMany({ select: { id: true, name: true } }),
      ]);

      return {
        ...summary,
        from: formatCalendarDate(fromDate),
        to: formatCalendarDate(toDate),
        branch_id: query.branch_id ?? null,
        currency: company.currency,
        time_zone: zone,
        today: formatCalendarDate(today),
        previous: {
          from: formatCalendarDate(prevFrom),
          to: formatCalendarDate(prevTo),
          orders: before.length,
          net_sales: beforeNet.toString(),
        },
        change: {
          orders: changePercent(money(summary.totals.orders), money(before.length)),
          net_sales: changePercent(money(summary.totals.net_sales), beforeNet),
        },
        names: { branches, categories, methods, apps },
      };
    });
  }

  private async orders(
    tx: TenantClient,
    branch: { branchId?: string },
    from: Date,
    to: Date,
    zone: string,
  ): Promise<SalesOrderRow[]> {
    const rows = await tx.restaurantOrder.findMany({
      // A merged order was not lost: its lines are sold on the bill it joined.
      where: { ...branch, createdAt: { gte: from, lt: to }, mergedIntoId: null },
      select: {
        branchId: true,
        type: true,
        channel: true,
        status: true,
        createdAt: true,
        subtotal: true,
        discount: true,
        tax: true,
        service: true,
        deliveryFee: true,
        total: true,
        appId: true,
        appCommission: true,
        items: {
          where: { comboOf: null },
          orderBy: { sortOrder: 'asc' },
          select: {
            menuItemId: true,
            name: true,
            sizeName: true,
            quantity: true,
            lineTotal: true,
            cost: true,
            menuItem: { select: { categoryId: true } },
          },
        },
      },
    });
    return rows.map((o) => ({
      branchId: o.branchId,
      type: o.type,
      channel: o.channel,
      status: o.status,
      day: formatCalendarDate(calendarDateIn(o.createdAt, zone)),
      hour: hourIn(o.createdAt, zone),
      subtotal: money(o.subtotal),
      discount: money(o.discount),
      tax: money(o.tax),
      service: money(o.service),
      deliveryFee: money(o.deliveryFee),
      total: money(o.total),
      app: o.appId === null ? null : { id: o.appId, commission: money(o.appCommission ?? '0') },
      items: o.items.map((i) => ({
        menuItemId: i.menuItemId,
        name: i.name,
        sizeName: i.sizeName,
        categoryId: i.menuItem?.categoryId ?? null,
        quantity: i.quantity,
        lineTotal: money(i.lineTotal),
        cost: i.cost === null ? null : money(i.cost),
      })),
    }));
  }
}
