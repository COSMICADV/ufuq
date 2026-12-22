'use client';

import { createTranslator, formatDecimal } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import { dayBefore, loadMorning } from '../../lib/online';
import type { BranchDay, Morning } from '../../lib/online';
import { todayIn } from '../../lib/supermarket';
import type { SupermarketMe } from '../../lib/supermarket';
import { DataTable, Field, Input, KpiCard } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { moneyText, StoreGate, storeBase } from './supermarket-parts';
import type { Surface } from './supermarket-parts';

/** `/admin/morning` — how every branch did yesterday, and what needs attention (owner). */
export function StoreMorning({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.morning.title')}
      description={t('supermarket.morning.help')}
      need="owner"
    >
      {(me) => <Day me={me} locale={locale} t={t} base={storeBase(locale, surface)} />}
    </StoreGate>
  );
}

function Day({
  me,
  locale,
  t,
  base,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly base: string;
}): React.JSX.Element {
  const [date, setDate] = useState(() => dayBefore(todayIn(me.time_zone)));
  const load = useCallback(
    (signal: AbortSignal) => loadMorning(locale, date, signal),
    [locale, date],
  );
  const day = useResource(load);
  return (
    <div className="morning">
      <Field label={t('supermarket.morning.day')}>
        <Input
          type="date"
          value={date}
          max={todayIn(me.time_zone)}
          onChange={(e) => e.target.value && setDate(e.target.value)}
        />
      </Field>
      {day.state.status === 'loading' ? <LoadingState t={t} rows={6} /> : null}
      {day.state.status === 'error' ? (
        <ErrorState t={t} error={day.state.error} onRetry={day.reload} />
      ) : null}
      {day.state.status === 'ready' ? (
        <Body me={me} locale={locale} t={t} base={base} day={day.state.value} />
      ) : null}
    </div>
  );
}

function margin(value: string | null, locale: Locale): string {
  return value === null ? '—' : `${formatDecimal(value, { locale })}%`;
}

function Body({
  me,
  locale,
  t,
  base,
  day,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly base: string;
  readonly day: Morning;
}): React.JSX.Element {
  const m = (amount: string): string => moneyText(amount, me, locale);
  const n = (count: number): string => formatDecimal(String(count), { locale });
  const a = day.attention;
  const attention = [
    [a.orders_waiting, 'orders_waiting', `${base}/online`],
    [a.riders_unsettled, 'riders_unsettled', `${base}/online`],
    [a.tills_with_difference, 'tills_with_difference', `${base}/store-day`],
    [a.lots_expiring, 'lots_expiring', `${base}/fresh`],
    [a.below_minimum, 'below_minimum', `${base}/purchasing`],
    [a.late_deliveries, 'late_deliveries', `${base}/purchasing`],
  ] as const;
  const totals = day.totals;
  const branchRow = (b: BranchDay): React.ReactNode[] => [
    <strong key="n">{b.branch.name}</strong>,
    m(b.sales),
    n(b.baskets),
    m(b.average),
    margin(b.margin_percent, locale),
    `${m(b.online_sales)} (${n(b.online_orders)})`,
    m(b.cash_difference),
    m(b.waste),
  ];
  return (
    <>
      <div className="morning__kpis">
        <KpiCard
          label={t('supermarket.morning.sales')}
          value={m(totals.sales)}
          delta={t('supermarket.morning.online_part', { amount: m(totals.online_sales) })}
        />
        <KpiCard
          label={t('supermarket.morning.baskets')}
          value={n(totals.baskets)}
          delta={t('supermarket.morning.online_orders', { count: n(totals.online_orders) })}
        />
        <KpiCard label={t('supermarket.morning.average')} value={m(totals.average)} delta="" />
        <KpiCard
          label={t('supermarket.morning.margin')}
          value={margin(totals.margin_percent, locale)}
          delta=""
        />
        <KpiCard
          label={t('supermarket.morning.cash_difference')}
          value={m(totals.cash_difference)}
          delta=""
        />
        <KpiCard label={t('supermarket.morning.waste')} value={m(totals.waste)} delta="" />
        <KpiCard
          label={t('supermarket.morning.near_expiry')}
          value={n(totals.near_expiry)}
          delta=""
        />
        <KpiCard
          label={t('supermarket.morning.below_minimum')}
          value={n(totals.below_minimum)}
          delta=""
        />
      </div>
      <div className="morning__split">
        <section className="store-card">
          <h2>{t('supermarket.morning.by_branch')}</h2>
          <DataTable
            headers={[
              t('supermarket.morning.branch'),
              t('supermarket.morning.sales'),
              t('supermarket.morning.baskets'),
              t('supermarket.morning.average'),
              t('supermarket.morning.margin'),
              t('supermarket.morning.online'),
              t('supermarket.morning.cash_difference'),
              t('supermarket.morning.waste'),
            ]}
            rows={day.branches.map(branchRow)}
          />
        </section>
        <section className="store-card">
          <h2>{t('supermarket.morning.attention')}</h2>
          {attention.every(([count]) => count === 0) ? (
            <p className="store-muted">{t('supermarket.morning.all_clear')}</p>
          ) : (
            <ul className="morning__attention">
              {attention
                .filter(([count]) => count > 0)
                .map(([count, key, href]) => (
                  <li key={key}>
                    <Link href={href}>
                      <strong>{n(count)}</strong> {t(`supermarket.morning.${key}`)}
                    </Link>
                  </li>
                ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
