/**
 * 1to1OS Business — restaurants and cafes: the owner's sales report. The sums
 * only; the service reads the rows and the screen draws them.
 *
 * What counts:
 *   - An order counts on the day and hour it was placed (the company's time
 *     zone), unless it was cancelled; cancelled orders are counted apart.
 *   - Net sales are what the food and drink sold for after discounts (the
 *     stamp card's free item is a discount): the total without VAT, the
 *     service charge and the delivery fee. That holds whether VAT sits on top
 *     of the prices or inside them (the cafe setting).
 *   - Payments count on the day they were taken, by payment method; refunds
 *     are taken off. Tips are shown apart: they are the staff's.
 *   - A line's cost is known only when the item had a recipe; the margin is
 *     shown only when every unit's cost is known.
 */
import { Decimal } from '@ufuq/money';

import { money, MONEY_SCALE } from './restaurant-rules.js';

/** The longest range one report covers. */
export const MAX_REPORT_DAYS = 366;

export interface SalesOrderRow {
  readonly branchId: string;
  readonly type: 'dine_in' | 'takeaway' | 'delivery';
  readonly channel: string;
  readonly status: string;
  /** `YYYY-MM-DD` and 0–23, in the company's time zone. */
  readonly day: string;
  readonly hour: number;
  readonly subtotal: Decimal;
  readonly discount: Decimal;
  readonly tax: Decimal;
  readonly service: Decimal;
  readonly deliveryFee: Decimal;
  readonly total: Decimal;
  /** From a delivery app: which, and what it keeps. */
  readonly app?: { readonly id: string; readonly commission: Decimal } | null;
  readonly items: readonly {
    readonly menuItemId: string | null;
    readonly name: string;
    readonly sizeName: string | null;
    readonly categoryId: string | null;
    readonly quantity: number;
    readonly lineTotal: Decimal;
    readonly cost: Decimal | null;
  }[];
}

export interface SalesPaymentRow {
  readonly methodId: string;
  readonly kind: string;
  readonly type: 'payment' | 'refund';
  readonly amount: Decimal;
  readonly tip: Decimal;
}

const zero = (): Decimal => Decimal.zero(MONEY_SCALE);

/** The order's own net sales: the total without VAT, service and the delivery fee. */
export function orderNet(
  o: Pick<SalesOrderRow, 'total' | 'tax' | 'service' | 'deliveryFee'>,
): Decimal {
  return o.total.subtract(o.tax).subtract(o.service).subtract(o.deliveryFee);
}

/**
 * How one line shares in the order's net sales: by its part of the lines'
 * total. The last line takes what rounding leaves, so the lines add up to
 * the order exactly.
 */
export function lineNets(o: SalesOrderRow): Decimal[] {
  const net = orderNet(o);
  const sum = Decimal.sum(
    o.items.map((i) => i.lineTotal),
    MONEY_SCALE,
  );
  if (o.items.length === 0) return [];
  if (!sum.isPositive()) return o.items.map(() => zero());
  const out: Decimal[] = [];
  let given = zero();
  o.items.forEach((item, index) => {
    if (index === o.items.length - 1) {
      out.push(net.subtract(given));
      return;
    }
    const share = net
      .rescale(8)
      .multiply(item.lineTotal.rescale(8), 'none')
      .divide(sum.rescale(8), 'nearest')
      .rescale(MONEY_SCALE, 'nearest');
    out.push(share);
    given = given.add(share);
  });
  return out;
}

/** "12.5" for a 12.5% rise; null when there is nothing to compare with. */
export function changePercent(now: Decimal, before: Decimal): string | null {
  if (!before.isPositive()) return null;
  return now
    .subtract(before)
    .rescale(4)
    .multiplyByInteger(100)
    .divide(before, 'nearest')
    .rescale(1, 'nearest')
    .toString();
}

function marginOf(sales: Decimal, cost: Decimal): string | null {
  if (!sales.isPositive()) return null;
  return sales
    .subtract(cost)
    .rescale(4)
    .multiplyByInteger(100)
    .divide(sales, 'nearest')
    .rescale(1, 'nearest')
    .toString();
}

/** A part of a whole, "12.5"; null when the whole is not positive. */
export function sharePercent(part: Decimal, whole: Decimal): string | null {
  if (!whole.isPositive()) return null;
  return part
    .rescale(4)
    .multiplyByInteger(100)
    .divide(whole, 'nearest')
    .rescale(1, 'nearest')
    .toString();
}

function average(total: Decimal, count: number): string {
  if (count === 0) return zero().toString();
  return total
    .rescale(4)
    .divideByInteger(count, 'nearest')
    .rescale(MONEY_SCALE, 'nearest')
    .toString();
}

export interface Totals {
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
}

export interface Bucket {
  readonly key: string;
  readonly orders: number;
  readonly net_sales: string;
  /** Its part of all net sales, "12.5"; null when there were none. */
  readonly share_percent: string | null;
}

export interface ProductRow {
  readonly key: string;
  readonly name: string;
  readonly size_name: string | null;
  readonly category_id: string | null;
  readonly units: number;
  readonly net_sales: string;
  readonly share_percent: string | null;
  readonly cost: string | null;
  readonly margin_percent: string | null;
}

export interface CategoryRow {
  readonly category_id: string | null;
  readonly units: number;
  readonly net_sales: string;
  readonly share_percent: string | null;
}

export interface MethodRow {
  readonly method_id: string;
  readonly kind: string;
  readonly payments: string;
  readonly refunds: string;
  readonly net: string;
  readonly tips: string;
  readonly count: number;
}

/** What a delivery app sold, keeps, and owes the restaurant. */
export interface AppRow {
  readonly app_id: string;
  readonly orders: number;
  readonly total: string;
  readonly commission: string;
  readonly net: string;
}

export interface SalesSummary {
  readonly totals: Totals;
  readonly by_day: readonly Bucket[];
  readonly by_hour: readonly Bucket[];
  readonly by_type: readonly Bucket[];
  readonly by_channel: readonly Bucket[];
  readonly by_branch: readonly Bucket[];
  readonly products: readonly ProductRow[];
  readonly categories: readonly CategoryRow[];
  readonly methods: readonly MethodRow[];
  readonly apps: readonly AppRow[];
}

class Tally {
  private readonly rows = new Map<string, { orders: number; net: Decimal }>();
  add(key: string, net: Decimal): void {
    const row = this.rows.get(key) ?? { orders: 0, net: zero() };
    row.orders += 1;
    row.net = row.net.add(net);
    this.rows.set(key, row);
  }
  list(whole: Decimal, keys?: readonly string[]): Bucket[] {
    const all = keys ?? [...this.rows.keys()];
    return all.map((key) => {
      const row = this.rows.get(key);
      const net = row?.net ?? zero();
      return {
        key,
        orders: row?.orders ?? 0,
        net_sales: net.toString(),
        share_percent: sharePercent(net, whole),
      };
    });
  }
}

/** Everything the report shows, from the period's orders and payments. */
export function summarize(
  orders: readonly SalesOrderRow[],
  payments: readonly SalesPaymentRow[],
  days: readonly string[],
): SalesSummary {
  let net = zero();
  let discounts = zero();
  let tax = zero();
  let service = zero();
  let fees = zero();
  let total = zero();
  let cost = zero();
  let costKnown = true;
  let count = 0;
  let cancelled = 0;
  let cancelledTotal = zero();
  const byDay = new Tally();
  const byHour = new Tally();
  const byType = new Tally();
  const byChannel = new Tally();
  const byBranch = new Tally();
  const products = new Map<
    string,
    {
      name: string;
      size: string | null;
      category: string | null;
      units: number;
      net: Decimal;
      cost: Decimal;
      costed: number;
    }
  >();
  const categories = new Map<string | null, { units: number; net: Decimal }>();

  const apps = new Map<string, { orders: number; total: Decimal; commission: Decimal }>();

  for (const o of orders) {
    if (o.status === 'cancelled') {
      cancelled += 1;
      cancelledTotal = cancelledTotal.add(o.total);
      continue;
    }
    const orderNetSales = orderNet(o);
    count += 1;
    net = net.add(orderNetSales);
    discounts = discounts.add(o.discount);
    tax = tax.add(o.tax);
    service = service.add(o.service);
    fees = fees.add(o.deliveryFee);
    total = total.add(o.total);
    byDay.add(o.day, orderNetSales);
    byHour.add(String(o.hour), orderNetSales);
    byType.add(o.type, orderNetSales);
    byChannel.add(o.channel, orderNetSales);
    byBranch.add(o.branchId, orderNetSales);
    if (o.app) {
      const row = apps.get(o.app.id) ?? { orders: 0, total: zero(), commission: zero() };
      row.orders += 1;
      row.total = row.total.add(o.total);
      row.commission = row.commission.add(o.app.commission);
      apps.set(o.app.id, row);
    }
    const shares = lineNets(o);
    o.items.forEach((item, i) => {
      const share = shares[i] ?? zero();
      const key = `${item.menuItemId ?? item.name}|${item.sizeName ?? ''}`;
      const p = products.get(key) ?? {
        name: item.name,
        size: item.sizeName,
        category: item.categoryId,
        units: 0,
        net: zero(),
        cost: zero(),
        costed: 0,
      };
      p.units += item.quantity;
      p.net = p.net.add(share);
      if (item.cost !== null) {
        p.cost = p.cost.add(item.cost);
        p.costed += item.quantity;
        cost = cost.add(item.cost);
      } else costKnown = false;
      products.set(key, p);
      const c = categories.get(item.categoryId) ?? { units: 0, net: zero() };
      c.units += item.quantity;
      c.net = c.net.add(share);
      categories.set(item.categoryId, c);
    });
  }

  const methods = new Map<
    string,
    { kind: string; paid: Decimal; refunded: Decimal; tips: Decimal; count: number }
  >();
  for (const p of payments) {
    const m = methods.get(p.methodId) ?? {
      kind: p.kind,
      paid: zero(),
      refunded: zero(),
      tips: zero(),
      count: 0,
    };
    if (p.type === 'refund') m.refunded = m.refunded.add(p.amount);
    else {
      m.paid = m.paid.add(p.amount);
      m.tips = m.tips.add(p.tip);
      m.count += 1;
    }
    methods.set(p.methodId, m);
  }

  const hours = Array.from({ length: 24 }, (_, h) => String(h));
  return {
    totals: {
      orders: count,
      net_sales: net.toString(),
      discounts: discounts.toString(),
      tax: tax.toString(),
      service: service.toString(),
      delivery_fees: fees.toString(),
      total: total.toString(),
      average_order: average(net, count),
      cost: count > 0 && costKnown ? cost.toString() : null,
      margin_percent: count > 0 && costKnown ? marginOf(net, cost) : null,
      cancelled_orders: cancelled,
      cancelled_total: cancelledTotal.toString(),
    },
    by_day: byDay.list(net, days),
    by_hour: byHour.list(net, hours),
    by_type: byType.list(net, ['dine_in', 'takeaway', 'delivery']),
    by_channel: byChannel.list(net),
    by_branch: byBranch.list(net),
    apps: [...apps].map(([app_id, a]) => ({
      app_id,
      orders: a.orders,
      total: a.total.toString(),
      commission: a.commission.toString(),
      net: a.total.subtract(a.commission).toString(),
    })),
    products: [...products.entries()]
      .map(([key, p]) => ({
        key,
        name: p.name,
        size_name: p.size,
        category_id: p.category,
        units: p.units,
        net_sales: p.net.toString(),
        share_percent: sharePercent(p.net, net),
        cost: p.costed === p.units ? p.cost.toString() : null,
        margin_percent: p.costed === p.units ? marginOf(p.net, p.cost) : null,
      }))
      .sort((a, b) => money(b.net_sales).compare(money(a.net_sales)) || b.units - a.units),
    categories: [...categories.entries()]
      .map(([id, c]) => ({
        category_id: id,
        units: c.units,
        net_sales: c.net.toString(),
        share_percent: sharePercent(c.net, net),
      }))
      .sort((a, b) => money(b.net_sales).compare(money(a.net_sales))),
    methods: [...methods.entries()]
      .map(([id, m]) => ({
        method_id: id,
        kind: m.kind,
        payments: m.paid.toString(),
        refunds: m.refunded.toString(),
        net: m.paid.subtract(m.refunded).toString(),
        tips: m.tips.toString(),
        count: m.count,
      }))
      .sort((a, b) => money(b.net).compare(money(a.net))),
  };
}

const hourFormats = new Map<string, Intl.DateTimeFormat>();

/** The hour (0–23) an instant falls in, as the zone's clocks show it. */
export function hourIn(instant: Date, timeZone: string): number {
  let format = hourFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    hourFormats.set(timeZone, format);
  }
  return Number(format.format(instant)) % 24;
}
