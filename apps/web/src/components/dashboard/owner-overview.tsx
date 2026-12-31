'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { formatDecimal, formatMoney, formatPercent, toBcp47 } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';

import { FreehandIcon } from '../freehand-icon';
import type { FreehandIconName } from '../freehand-icon';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';
import { barShape, loadOverview, neighbour, OVERVIEW_PERIODS } from '../../lib/overview';
import type { Overview, OverviewPeriod } from '../../lib/overview';
import '../../styles/overview.css';

/**
 * The owner's overview: one page for today, the last 7 days or a month, in
 * the same order every time — sales and their chart, invoices, profit and
 * spending, the team, the stock, what is waiting for a decision, the best
 * sellers and the branches. Every block opens the page it sums up.
 */
export function OwnerOverview({
  locale,
  t,
}: {
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const [period, setPeriod] = useState<OverviewPeriod>('day');
  const [date, setDate] = useState<string | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => loadOverview(locale, period, date, signal),
    [locale, period, date],
  );
  const resource = useResource(load);
  const shown = resource.state.status === 'ready' ? resource.state.value : null;

  return (
    <section className="ov" aria-labelledby="ov-title">
      <div className="ov-head">
        <h2 id="ov-title">{t('overview.title')}</h2>
        <div className="ov-seg" role="group" aria-label={t('overview.period_label')}>
          {OVERVIEW_PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={p === period}
              onClick={() => {
                setPeriod(p);
                setDate(null);
              }}
            >
              {t(`overview.period_${p}`)}
            </button>
          ))}
        </div>
      </div>
      {shown ? (
        <div className="ov-when">
          <button
            type="button"
            className="ov-step"
            aria-label={t('overview.earlier')}
            onClick={() => {
              setDate(neighbour(period, shown, -1));
            }}
          >
            <FreehandIcon name="chevron" size={20} className="ov-step__back" />
          </button>
          <span>{whenLabel(shown, locale, t)}</span>
          <button
            type="button"
            className="ov-step"
            aria-label={t('overview.later')}
            disabled={shown.to >= shown.today}
            onClick={() => {
              setDate(neighbour(period, shown, 1));
            }}
          >
            <FreehandIcon name="chevron" size={20} className="ov-step__next" />
          </button>
        </div>
      ) : null}
      {resource.state.status === 'error' ? (
        <ErrorState error={resource.state.error} t={t} onRetry={resource.reload} />
      ) : shown === null ? (
        <LoadingState t={t} rows={6} />
      ) : (
        <Body data={shown} locale={locale} t={t} />
      )}
    </section>
  );
}

function Body({
  data,
  locale,
  t,
}: {
  readonly data: Overview;
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const base = `/${locale}/admin`;
  const cur = (amount: string): string => formatMoney(amount, data.currency, { locale });
  const num = (n: number): string => formatDecimal(String(n), { locale });
  const pct = (n: number): string => formatPercent(String(n), { locale });
  const { sales, team, stock, attention, spending } = data;

  interface AttentionRow {
    readonly key: string;
    readonly count: number;
    readonly href: string | null;
    readonly icon: FreehandIconName;
    readonly extra: string;
  }
  const rows: AttentionRow[] = [
    {
      key: 'requests',
      count: attention.requests,
      href: `${base}/requests`,
      icon: 'message',
      extra: '',
    },
    {
      key: 'tills',
      count: attention.tills_with_difference,
      href: null,
      icon: 'coins',
      extra: attention.tills_with_difference
        ? cur(attention.cash_difference.replace(/^-/, ''))
        : '',
    },
    { key: 'low', count: stock.below_minimum, href: `${base}/inventory`, icon: 'box', extra: '' },
    { key: 'expiry', count: stock.near_expiry, href: `${base}/fresh`, icon: 'calendar', extra: '' },
    {
      key: 'tasks',
      count: attention.overdue_tasks,
      href: `${base}/tasks`,
      icon: 'checkbox',
      extra: '',
    },
    {
      key: 'deliveries',
      count: attention.late_deliveries,
      href: `${base}/purchasing`,
      icon: 'clipboard',
      extra: '',
    },
  ];
  const attentionRows = rows.filter((r) => r.count > 0);

  return (
    <>
      {data.sells ? (
        <>
          <div className="ov-hero">
            <small>{t('overview.sales')}</small>
            <strong className="ov-big">{cur(sales.total)}</strong>
            <Change
              value={sales.change_percent}
              t={t}
              pct={pct}
              label={t(`overview.vs_${data.period}`)}
            />
            <Chart data={data} locale={locale} t={t} cur={cur} />
          </div>
          <div className="ov-grid4">
            <Box label={t('overview.invoices')} value={num(sales.invoices)}>
              <Change value={sales.invoices_change_percent} t={t} pct={pct} small />
            </Box>
            <Box label={t('overview.average')} value={cur(sales.average)}>
              <Change value={sales.average_change_percent} t={t} pct={pct} small />
            </Box>
            <Box
              label={t('overview.profit')}
              value={sales.profit === null ? '—' : cur(sales.profit)}
            >
              <em className="ov-note">
                {sales.profit_percent === null
                  ? t('overview.profit_unknown')
                  : t('overview.profit_share', { percent: pct(sales.profit_percent) })}
              </em>
            </Box>
            <Box label={t('overview.spending')} value={cur(spending.total)}>
              <em className="ov-note">
                {spending.payroll !== null
                  ? t('overview.spending_payroll', { amount: cur(spending.payroll) })
                  : t('overview.spending_bills', { count: num(spending.bill_count) })}
              </em>
            </Box>
          </div>
        </>
      ) : null}

      <div className="ov-cols">
        <div className="ov-block">
          <h3>
            {t('overview.team')}
            <Link href={`${base}/attendance`}>{t('overview.details')}</Link>
          </h3>
          <div className="ov-row3">
            <Stat
              value={team.attendance_rate === null ? '—' : pct(team.attendance_rate)}
              label={t('overview.team_rate')}
            />
            <Stat value={num(team.late)} label={t('overview.team_late')} warn={team.late > 0} />
            <Stat value={num(team.leave_days)} label={t('overview.team_leave')} />
          </div>
        </div>
        {data.sells || stock.below_minimum + stock.near_expiry > 0 ? (
          <div className="ov-block">
            <h3>
              {t('overview.stock')}
              <Link href={`${base}/inventory`}>{t('overview.details')}</Link>
            </h3>
            <div className="ov-row3">
              <Stat
                value={num(stock.below_minimum)}
                label={t('overview.stock_low')}
                warn={stock.below_minimum > 0}
              />
              <Stat
                value={num(stock.near_expiry)}
                label={t('overview.stock_expiry')}
                warn={stock.near_expiry > 0}
              />
              <Stat value={cur(stock.waste)} label={t('overview.stock_waste')} />
            </div>
          </div>
        ) : null}
      </div>

      <div className="ov-block">
        <h3>{t('overview.attention')}</h3>
        {attentionRows.length === 0 ? (
          <p className="ov-clear">
            <FreehandIcon name="check" size={20} />
            {t('overview.attention_clear')}
          </p>
        ) : (
          <ul className="ov-list">
            {attentionRows.map((r) => {
              const inner = (
                <>
                  <span className="ov-list__icon">
                    <FreehandIcon name={r.icon} size={20} />
                  </span>
                  <span className="ov-list__text">{t(`overview.att_${r.key}`)}</span>
                  <b>{r.extra || num(r.count)}</b>
                  {r.href ? (
                    <FreehandIcon name="chevron" size={18} className="ov-list__go" />
                  ) : null}
                </>
              );
              return (
                <li key={r.key}>
                  {r.href ? <Link href={r.href}>{inner}</Link> : <div>{inner}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {data.sells && (data.top.length > 0 || data.branches.length > 1) ? (
        <div className="ov-cols">
          {data.top.length > 0 ? (
            <div className="ov-block">
              <h3>{t('overview.top')}</h3>
              <ol className="ov-list ov-top">
                {data.top.map((p, i) => (
                  <li key={p.name}>
                    <div>
                      <span className="ov-rank">{num(i + 1)}</span>
                      <span className="ov-list__text">
                        {p.name}
                        <small>× {formatDecimal(trimZeros(p.quantity), { locale })}</small>
                      </span>
                      <b>{cur(p.total)}</b>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {data.branches.length > 1 ? (
            <div className="ov-block">
              <h3>{t('overview.branches')}</h3>
              <ul className="ov-list">
                {data.branches.map((b) => {
                  const most = Math.max(1, ...data.branches.map((x) => Number(x.total)));
                  return (
                    <li key={b.id}>
                      <div className="ov-branch">
                        <span className="ov-list__text">{b.name}</span>
                        <b>{cur(b.total)}</b>
                        <span className="ov-meter" aria-hidden="true">
                          <i
                            style={{
                              inlineSize: `calc(100% * ${b.total} / ${String(most)})`,
                            }}
                          />
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Box({
  label,
  value,
  children,
}: {
  readonly label: string;
  readonly value: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="ov-box">
      <small>{label}</small>
      <strong>{value}</strong>
      {children}
    </div>
  );
}

function Stat({
  value,
  label,
  warn = false,
}: {
  readonly value: string;
  readonly label: string;
  readonly warn?: boolean;
}): React.JSX.Element {
  return (
    <div className={`ov-stat${warn ? ' ov-stat--warn' : ''}`}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function Change({
  value,
  t,
  pct,
  label,
  small = false,
}: {
  readonly value: number | null;
  readonly t: Translator;
  readonly pct: (n: number) => string;
  readonly label?: string;
  readonly small?: boolean;
}): React.JSX.Element {
  if (value === null)
    return (
      <em className={`ov-change ov-change--none${small ? ' ov-change--small' : ''}`}>
        {small ? '—' : t('overview.no_compare')}
      </em>
    );
  const dir = value > 0 ? 'up' : value < 0 ? 'down' : 'same';
  const text = `${dir === 'up' ? '↑' : dir === 'down' ? '↓' : '='} ${pct(Math.abs(value))}`;
  return (
    <em className={`ov-change ov-change--${dir}${small ? ' ov-change--small' : ''}`}>
      {label ? `${text} ${label}` : text}
    </em>
  );
}

/** Bars, newest at the reading end: hours for a day, days for a week or a month. */
function Chart({
  data,
  locale,
  t,
  cur,
}: {
  readonly data: Overview;
  readonly locale: Locale;
  readonly t: Translator;
  readonly cur: (amount: string) => string;
}): React.JSX.Element {
  const series = data.sales.series;
  const { heights, best } = barShape(series.map((s) => s.total));
  const W = 640;
  const H = 150;
  const base = H - 24;
  const top = 22;
  const gap = series.length > 20 ? 3 : 8;
  const bw = (W - gap * (series.length - 1)) / series.length;
  const rtl = locale === 'ar';
  const xOf = (i: number): number => (rtl ? W - (i + 1) * bw - i * gap : i * (bw + gap));
  const bcp = `${toBcp47(locale)}-u-nu-latn`;
  const label = (key: string, i: number): string | null => {
    if (data.period === 'day') {
      const h = Number(key);
      if (h % 3 !== 0 && i !== best) return null;
      return new Intl.DateTimeFormat(bcp, { hour: 'numeric', hour12: true, timeZone: 'UTC' })
        .format(new Date(Date.UTC(2026, 0, 1, h)))
        .replace(/\s/g, '');
    }
    const d = new Date(`${key}T12:00:00Z`);
    if (data.period === 'week')
      return new Intl.DateTimeFormat(bcp, { weekday: 'short', timeZone: 'UTC' }).format(d);
    const day = d.getUTCDate();
    return day === 1 || day % 7 === 1 || i === best ? new Intl.NumberFormat(bcp).format(day) : null;
  };
  const values = series.map((s) => Number(s.total));
  const counted =
    data.period === 'day' ? values : values.filter((_, i) => series[i]!.key <= data.today);
  const avg = counted.length ? counted.reduce((a, b) => a + b, 0) / counted.length : 0;
  const max = Math.max(0, ...values);
  const avgY = max > 0 ? base - (avg / max) * (base - top) : null;
  const nothing = best === -1;

  return (
    <figure className="ov-chart">
      <svg
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        role="img"
        aria-label={t(data.period === 'day' ? 'overview.chart_hours' : 'overview.chart_days')}
      >
        {series.map((s, i) => {
          const h = Math.max(heights[i]! * (base - top), s.total === '0.00' ? 0 : 3);
          const x = xOf(i);
          const l = label(s.key, i);
          return (
            <g key={s.key}>
              <rect
                className={i === best ? 'ov-bar ov-bar--best' : 'ov-bar'}
                x={x}
                y={base - h}
                width={bw}
                height={Math.max(h, 0)}
                rx={Math.min(4, bw / 2)}
              >
                <title>{`${l ?? s.key}: ${cur(s.total)}`}</title>
              </rect>
              {l ? (
                <text className="ov-axis" x={x + bw / 2} y={H - 6} textAnchor="middle">
                  {l}
                </text>
              ) : null}
              {i === best ? (
                <text className="ov-peak" x={x + bw / 2} y={base - h - 6} textAnchor="middle">
                  {new Intl.NumberFormat(bcp, { maximumFractionDigits: 0 }).format(values[i]!)}
                </text>
              ) : null}
            </g>
          );
        })}
        {data.period !== 'day' && avgY !== null ? (
          <line className="ov-avg" x1={0} x2={W} y1={avgY} y2={avgY} />
        ) : null}
        <line className="ov-base" x1={0} x2={W} y1={base} y2={base} />
      </svg>
      <figcaption>
        {nothing
          ? t('overview.empty_sales')
          : t(data.period === 'day' ? 'overview.chart_hours' : 'overview.chart_days')}
      </figcaption>
    </figure>
  );
}

function whenLabel(data: Overview, locale: Locale, t: Translator): string {
  const bcp = `${toBcp47(locale)}-u-nu-latn`;
  const day = (s: string, opts: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(bcp, { ...opts, timeZone: 'UTC' }).format(new Date(`${s}T12:00:00Z`));
  if (data.period === 'day') {
    const text = day(data.from, { weekday: 'long', day: 'numeric', month: 'long' });
    return data.from === data.today ? t('overview.today_label', { date: text }) : text;
  }
  if (data.period === 'week')
    return t('overview.week_label', {
      from: day(data.from, { day: 'numeric', month: 'short' }),
      to: day(data.to, { day: 'numeric', month: 'short' }),
    });
  return day(data.from, { month: 'long', year: 'numeric' });
}

/** "12.000" → "12", "1.250" → "1.25": a quantity without its padding. */
function trimZeros(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}
