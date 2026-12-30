'use client';

import { createTranslator, formatDecimal, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import type { RestaurantMe } from '../../lib/restaurant';
import {
  barShare,
  largest,
  loadSales,
  presetOf,
  presetRange,
  PRESETS,
} from '../../lib/restaurant-sales';
import type { SalesBucket, SalesReport } from '../../lib/restaurant-sales';
import { todayIn } from '../../lib/supermarket';
import { Button, DataTable, EmptyState, Field, Input, KpiCard, Select } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { RestaurantGate } from './restaurant-parts';

/**
 * `/admin/restaurant/sales` — the owner's sales: net sales, orders and the
 * average order for any days, against the days before; by hour and day; and
 * by product, category, payment method and kind of order.
 */
export function RestaurantSales({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.sales.title')}
      description={t('restaurant.sales.help')}
      need="owner"
      wide
    >
      {(me) => <Report me={me} locale={locale} t={t} />}
    </RestaurantGate>
  );
}

function Report({
  me,
  locale,
  t,
}: {
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const today = todayIn(me.time_zone);
  const [range, setRange] = useState(() => presetRange('today', today));
  const [branchId, setBranchId] = useState<string | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => loadSales(locale, { ...range, branchId }, signal),
    [locale, range, branchId],
  );
  const report = useResource(load);
  const chosen = presetOf(range, today);

  return (
    <div className="rsales">
      <div className="rsales__filters" role="group" aria-label={t('restaurant.sales.range')}>
        <div className="rsales__presets">
          {PRESETS.map((p) => (
            <Button
              key={p}
              size="sm"
              variant={chosen === p ? 'primary' : 'secondary'}
              aria-pressed={chosen === p}
              onClick={() => setRange(presetRange(p, today))}
            >
              {t(`restaurant.sales.preset_${p}`)}
            </Button>
          ))}
        </div>
        <Field label={t('restaurant.sales.from')}>
          <Input
            type="date"
            value={range.from}
            max={range.to}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))}
          />
        </Field>
        <Field label={t('restaurant.sales.to')}>
          <Input
            type="date"
            value={range.to}
            min={range.from}
            max={today}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))}
          />
        </Field>
        {me.branches.length > 1 ? (
          <Field label={t('restaurant.sales.branch')}>
            <Select value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value || null)}>
              <option value="">{t('restaurant.sales.all_branches')}</option>
              {me.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>
      {report.state.status === 'loading' ? <LoadingState t={t} rows={8} /> : null}
      {report.state.status === 'error' ? (
        <ErrorState t={t} error={report.state.error} onRetry={report.reload} />
      ) : null}
      {report.state.status === 'ready' ? (
        <Body t={t} locale={locale} report={report.state.value} />
      ) : null}
    </div>
  );
}

function Body({
  t,
  locale,
  report,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly report: SalesReport;
}): React.JSX.Element {
  const money = (v: string): string =>
    formatMoney(v, report.currency, { locale, showDecimals: true });
  const percent = (v: string | null): string =>
    v === null ? '—' : `${formatDecimal(v, { locale })}%`;
  const change = (v: string | null): string =>
    v === null
      ? t('restaurant.sales.no_compare')
      : t('restaurant.sales.vs_before', {
          change: `${v.startsWith('-') ? '' : '+'}${formatDecimal(v, { locale })}%`,
        });
  const totals = report.totals;
  const category = new Map(report.names.categories.map((c) => [c.id, c.name]));
  const method = new Map(report.names.methods.map((m) => [m.id, m.name]));
  const branch = new Map(report.names.branches.map((b) => [b.id, b.name]));

  return (
    <>
      <div className="rsales__kpis">
        <KpiCard
          label={t('restaurant.sales.net_sales')}
          value={money(totals.net_sales)}
          delta={change(report.change.net_sales)}
        />
        <KpiCard
          label={t('restaurant.sales.orders')}
          value={formatDecimal(String(totals.orders), { locale })}
          delta={change(report.change.orders)}
        />
        <KpiCard
          label={t('restaurant.sales.average')}
          value={money(totals.average_order)}
          delta={t('restaurant.sales.average_help')}
        />
        <KpiCard
          label={t('restaurant.sales.margin')}
          value={percent(totals.margin_percent)}
          delta={
            totals.orders === 0
              ? ''
              : totals.cost === null
                ? t('restaurant.sales.margin_unknown')
                : t('restaurant.sales.cost_is', { cost: money(totals.cost) })
          }
        />
      </div>
      <p className="rsales__line">
        {t('restaurant.sales.money_line', {
          total: money(totals.total),
          tax: money(totals.tax),
          service: money(totals.service),
          fees: money(totals.delivery_fees),
          discounts: money(totals.discounts),
        })}
        {totals.cancelled_orders > 0
          ? ` · ${t('restaurant.sales.cancelled', {
              count: String(totals.cancelled_orders),
              total: money(totals.cancelled_total),
            })}`
          : ''}
      </p>

      {totals.orders === 0 ? (
        <EmptyState
          title={t('restaurant.sales.empty_title')}
          description={t('restaurant.sales.empty_help')}
          action={null}
        />
      ) : (
        <>
          <Bars
            t={t}
            title={t('restaurant.sales.by_hour')}
            buckets={report.by_hour}
            label={(b) => `${b.key.padStart(2, '0')}:00`}
            tick={(b) => (Number(b.key) % 6 === 0 ? b.key.padStart(2, '0') : '')}
            money={money}
          />
          {report.by_day.length > 1 ? (
            <Bars
              t={t}
              title={t('restaurant.sales.by_day')}
              buckets={report.by_day}
              label={(b) => dayText(b.key, locale)}
              tick={(b, i, n) => (n <= 7 || i % Math.ceil(n / 6) === 0 ? b.key.slice(8) : '')}
              money={money}
            />
          ) : null}

          <section className="store-card rsales__section">
            <h2>{t('restaurant.sales.products')}</h2>
            <DataTable
              headers={[
                t('restaurant.sales.product'),
                t('restaurant.sales.category'),
                t('restaurant.sales.units'),
                t('restaurant.sales.net_sales'),
                t('restaurant.sales.share'),
                t('restaurant.sales.margin'),
              ]}
              rows={report.products.map((p) => [
                p.size_name ? `${p.name} · ${p.size_name}` : p.name,
                p.category_id ? (category.get(p.category_id) ?? '—') : '—',
                formatDecimal(String(p.units), { locale }),
                money(p.net_sales),
                percent(p.share_percent),
                percent(p.margin_percent),
              ])}
            />
          </section>

          <div className="rsales__two">
            <section className="store-card rsales__section">
              <h2>{t('restaurant.sales.categories')}</h2>
              <DataTable
                headers={[
                  t('restaurant.sales.category'),
                  t('restaurant.sales.units'),
                  t('restaurant.sales.net_sales'),
                  t('restaurant.sales.share'),
                ]}
                rows={report.categories.map((c) => [
                  c.category_id
                    ? (category.get(c.category_id) ?? '—')
                    : t('restaurant.sales.no_category'),
                  formatDecimal(String(c.units), { locale }),
                  money(c.net_sales),
                  percent(c.share_percent),
                ])}
              />
            </section>
            <section className="store-card rsales__section">
              <h2>{t('restaurant.sales.kinds')}</h2>
              <DataTable
                headers={[
                  t('restaurant.sales.kind'),
                  t('restaurant.sales.orders'),
                  t('restaurant.sales.net_sales'),
                ]}
                rows={[
                  ...report.by_type.map((b) => [
                    t(`restaurant.sales.type_${b.key}`),
                    formatDecimal(String(b.orders), { locale }),
                    money(b.net_sales),
                  ]),
                  ...report.by_channel
                    .filter((b) => b.key === 'online')
                    .map((b) => [
                      t('restaurant.sales.online'),
                      formatDecimal(String(b.orders), { locale }),
                      money(b.net_sales),
                    ]),
                ]}
              />
            </section>
          </div>

          <section className="store-card rsales__section">
            <h2>{t('restaurant.sales.methods')}</h2>
            <p className="store-muted">{t('restaurant.sales.methods_help')}</p>
            <DataTable
              headers={[
                t('restaurant.sales.method'),
                t('restaurant.sales.payments_count'),
                t('restaurant.sales.paid'),
                t('restaurant.sales.refunds'),
                t('restaurant.sales.net'),
                t('restaurant.sales.tips'),
              ]}
              rows={report.methods.map((m) => [
                method.get(m.method_id) ?? t(`restaurant.sales.kind_${m.kind}`),
                formatDecimal(String(m.count), { locale }),
                money(m.payments),
                money(m.refunds),
                money(m.net),
                money(m.tips),
              ])}
            />
          </section>

          {(report.apps ?? []).length > 0 ? (
            <section className="store-card rsales__section">
              <h2>{t('restaurant.growth.apps')}</h2>
              <p className="store-muted">{t('restaurant.growth.apps_report_help')}</p>
              <DataTable
                headers={[
                  t('restaurant.growth.app_name'),
                  t('restaurant.sales.orders'),
                  t('restaurant.growth.app_total'),
                  t('restaurant.growth.app_commission'),
                  t('restaurant.growth.app_owes'),
                ]}
                rows={(report.apps ?? []).map((a) => [
                  report.names.apps?.find((x) => x.id === a.app_id)?.name ?? '—',
                  formatDecimal(String(a.orders), { locale }),
                  money(a.total),
                  money(a.commission),
                  money(a.net),
                ])}
              />
            </section>
          ) : null}

          {!report.branch_id && report.by_branch.length > 1 ? (
            <section className="store-card rsales__section">
              <h2>{t('restaurant.sales.branches')}</h2>
              <DataTable
                headers={[
                  t('restaurant.sales.branch'),
                  t('restaurant.sales.orders'),
                  t('restaurant.sales.net_sales'),
                  t('restaurant.sales.share'),
                ]}
                rows={report.by_branch.map((b) => [
                  branch.get(b.key) ?? '—',
                  formatDecimal(String(b.orders), { locale }),
                  money(b.net_sales),
                  percent(b.share_percent),
                ])}
              />
            </section>
          ) : null}
        </>
      )}
      <p className="store-muted rsales__note">{t('restaurant.sales.note')}</p>
    </>
  );
}

function dayText(date: string, locale: Locale): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * One series as columns: each bar's height against the tallest, its value on
 * hover or focus, and the same numbers as a table under it.
 */
function Bars({
  t,
  title,
  buckets,
  label,
  tick,
  money,
}: {
  readonly t: Translator;
  readonly title: string;
  readonly buckets: readonly SalesBucket[];
  readonly label: (b: SalesBucket) => string;
  readonly tick: (b: SalesBucket, index: number, count: number) => string;
  readonly money: (v: string) => string;
}): React.JSX.Element {
  const top = largest(buckets);
  return (
    <section className="store-card rsales__section">
      <h2>{title}</h2>
      <div className="rsales__chart" dir="ltr">
        <span className="rsales__top">{money(top)}</span>
        <ol className="rsales__bars" style={{ ['--n' as string]: String(buckets.length) }}>
          {buckets.map((b, i) => {
            const text = `${label(b)}: ${money(b.net_sales)} · ${t('restaurant.sales.orders_count', { count: String(b.orders) })}`;
            return (
              <li key={b.key} tabIndex={0} aria-label={text} className="rsales__bar">
                <span
                  className="rsales__fill"
                  style={{ blockSize: `${String(barShare(b.net_sales, top))}%` }}
                />
                <span className="rsales__tip" role="tooltip">
                  <strong>{label(b)}</strong>
                  {money(b.net_sales)}
                  <small>{t('restaurant.sales.orders_count', { count: String(b.orders) })}</small>
                </span>
                <span className="rsales__tick" aria-hidden="true">
                  {tick(b, i, buckets.length)}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <details className="rsales__table">
        <summary>{t('restaurant.sales.as_table')}</summary>
        <DataTable
          headers={[title, t('restaurant.sales.orders'), t('restaurant.sales.net_sales')]}
          rows={buckets
            .filter((b) => b.orders > 0)
            .map((b) => [label(b), String(b.orders), money(b.net_sales)])}
        />
      </details>
    </section>
  );
}
