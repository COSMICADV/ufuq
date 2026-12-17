'use client';

import { createTranslator, formatTime } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import { loadStoreDay, todayIn } from '../../lib/supermarket';
import type { SupermarketMe, TillShift } from '../../lib/supermarket';
import { Badge, Button, DataTable, EmptyState, Input, KpiCard, Modal } from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import {
  BranchSelect,
  moneyText,
  printReceipt,
  StoreGate,
  useStoreBranch,
} from './supermarket-parts';
import type { Surface } from './supermarket-parts';
import { ShiftReport } from './till';

/** `/…/store-day` — a branch's day: every till, the money by method, and whether all are closed. */
export function SupermarketDay({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.day.title')}
      description={t('supermarket.day.help')}
      need="sales.view_branch"
    >
      {(me) => <Day me={me} locale={locale} />}
    </StoreGate>
  );
}

function Day({
  me,
  locale,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [branch, chooseBranch] = useStoreBranch(me);
  const [date, setDate] = useState(() => todayIn(me.time_zone));
  const [open, setOpen] = useState<TillShift | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      loadStoreDay(
        locale,
        { date, ...(me.owner && branch ? { branch_id: branch.id } : {}) },
        signal,
      ),
    [locale, date, me.owner, branch],
  );
  const day = useResource(load);
  const m = (v: string): string => moneyText(v, me, locale);
  return (
    <>
      <div className="store-filters">
        <BranchSelect t={t} me={me} branch={branch} onChange={chooseBranch} />
        <label className="store-branch">
          <span>{t('supermarket.sales.date')}</span>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      {day.state.status === 'loading' ? <LoadingState t={t} rows={6} /> : null}
      {day.state.status === 'error' ? (
        <ErrorState t={t} error={day.state.error} onRetry={day.reload} />
      ) : null}
      {day.state.status === 'ready' ? (
        <>
          <p className={day.state.value.all_closed ? 'store-ok' : 'store-failure'} role="status">
            {day.state.value.shifts.length === 0
              ? t('supermarket.day.no_tills')
              : day.state.value.all_closed
                ? t('supermarket.day.all_closed')
                : t('supermarket.day.still_open', {
                    count: String(
                      day.state.value.shifts.filter((s) => s.closed_at === null).length,
                    ),
                  })}
          </p>
          <div className="store-kpis">
            <KpiCard
              label={t('supermarket.day.net')}
              value={m(day.state.value.totals.net)}
              delta={t('supermarket.day.sales_count', {
                count: String(day.state.value.totals.sales),
              })}
            />
            <KpiCard
              label={t('supermarket.day.returned')}
              value={m(day.state.value.totals.returned)}
              delta={t('supermarket.day.returns_count', {
                count: String(day.state.value.totals.returns),
              })}
            />
            <KpiCard
              label={t('supermarket.day.vat')}
              value={m(day.state.value.totals.tax_included)}
              delta={t('supermarket.day.voided', { count: String(day.state.value.totals.voided) })}
            />
            <KpiCard
              label={t('supermarket.day.cash_difference')}
              value={m(day.state.value.totals.cash_difference)}
              delta={t('supermarket.day.difference_help')}
            />
          </div>
          {day.state.value.by_method.length > 0 ? (
            <section className="store-card">
              <h2>{t('supermarket.day.by_method')}</h2>
              <dl className="store-pay-summary">
                {day.state.value.by_method.map((method) => (
                  <div key={method.method_id}>
                    <dt>{method.name}</dt>
                    <dd>{m(method.net)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {day.state.value.shifts.length === 0 ? (
            <EmptyState
              title={t('supermarket.day.no_tills')}
              description={t('supermarket.day.no_tills_help')}
              action={null}
            />
          ) : (
            <DataTable
              headers={[
                t('supermarket.day.cashier'),
                t('supermarket.day.opened'),
                t('supermarket.day.sales'),
                t('supermarket.day.expected'),
                t('supermarket.day.difference'),
                '',
              ]}
              rows={day.state.value.shifts.map((s) => [
                <Cell key="c" label={t('supermarket.day.cashier')}>
                  {s.user.name}
                  {s.closed_at === null ? (
                    <Badge tone="warning">{t('supermarket.day.open')}</Badge>
                  ) : null}
                </Cell>,
                <Cell key="o" label={t('supermarket.day.opened')}>
                  {formatTime(new Date(s.opened_at), { locale, timeZone: me.time_zone })}
                </Cell>,
                <Cell key="s" label={t('supermarket.day.sales')}>
                  <span className="store-num">{m(s.sales.total)}</span>
                </Cell>,
                <Cell key="e" label={t('supermarket.day.expected')}>
                  <span className="store-num">{m(s.expected_cash)}</span>
                </Cell>,
                <Cell key="d" label={t('supermarket.day.difference')}>
                  {s.difference === null ? (
                    '—'
                  ) : s.difference === '0.00' ? (
                    <Badge tone="success">{t('supermarket.day.matches')}</Badge>
                  ) : (
                    <Badge tone="danger">{m(s.difference)}</Badge>
                  )}
                </Cell>,
                <Button key="r" variant="secondary" size="sm" onClick={() => setOpen(s)}>
                  {t('supermarket.day.report')}
                </Button>,
              ])}
            />
          )}
        </>
      ) : null}
      {open ? (
        <Modal
          open
          title={t('supermarket.report.title')}
          closeLabel={t('supermarket.close')}
          onClose={() => setOpen(null)}
          footer={<Button onClick={printReceipt}>{t('supermarket.receipt.print')}</Button>}
        >
          <div className="store-print">
            <ShiftReport shift={open} me={me} locale={locale} />
          </div>
        </Modal>
      ) : null}
    </>
  );
}
