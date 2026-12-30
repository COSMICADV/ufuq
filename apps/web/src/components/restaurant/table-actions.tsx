'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useEffect, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import { canJoin, listOrders, loadTables, mergeOrders, moveOrder } from '../../lib/restaurant';
import type { Order, RestaurantMe, Table } from '../../lib/restaurant';
import { Button } from '../design-system';
import { LoadingState } from '../settings/screen-states';

import { money, StatusBadge } from './restaurant-parts';

/**
 * A seated order: move it to another table, or bring another table's order
 * onto its bill. Orders that cannot join (still cooking while this one is
 * served, or part paid) are not offered; the server checks again.
 */
export function TableActions({
  t,
  locale,
  me,
  order,
  onOrder,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly order: Order;
  readonly onOrder: (order: Order) => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<'move' | 'merge' | null>(null);
  const [tables, setTables] = useState<readonly Table[] | null>(null);
  const [others, setOthers] = useState<readonly Order[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (mode === 'move') {
      setTables(null);
      loadTables(locale, order.branch.id).then(setTables, () =>
        setProblem(t('restaurant.load_failed')),
      );
    }
    if (mode === 'merge') {
      setOthers(null);
      Promise.all([
        listOrders(locale, 'active', order.branch.id),
        listOrders(locale, 'history', order.branch.id),
      ]).then(
        ([active, finished]) =>
          setOthers([...active, ...finished].filter((other) => canJoin(order, other))),
        () => setProblem(t('restaurant.load_failed')),
      );
    }
  }, [mode, locale]);

  const run = async (action: () => Promise<Order>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      onOrder(await action());
      setMode(null);
    } catch (error) {
      setProblem(
        t(
          error instanceof ApiError && error.fields.order_id?.includes('not_ready')
            ? 'restaurant.join.not_ready'
            : error instanceof ApiError && error.code === 'ORDER_HAS_PAYMENTS'
              ? 'restaurant.join.paid'
              : 'restaurant.orders.action_failed',
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="table-actions">
      {mode === null ? (
        <div className="pos__toolbar">
          <Button variant="secondary" size="sm" onClick={() => setMode('move')}>
            {t('restaurant.join.move')}
          </Button>
          {order.payment?.lines.length === 0 ? (
            <Button variant="secondary" size="sm" onClick={() => setMode('merge')}>
              {t('restaurant.join.merge')}
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="table-actions__head">
            <strong>
              {t(mode === 'move' ? 'restaurant.join.move_to' : 'restaurant.join.merge_which')}
            </strong>
            <Button variant="ghost" size="sm" onClick={() => setMode(null)}>
              {t('restaurant.cancel')}
            </Button>
          </div>
          {mode === 'move' ? (
            tables === null ? (
              <LoadingState t={t} rows={2} />
            ) : (
              <ul className="table-grid table-grid--pick">
                {tables
                  .filter((x) => x.id !== order.table?.id)
                  .map((table) => (
                    <li key={table.id}>
                      <button
                        type="button"
                        className={`table-tile${table.occupied_by ? ' table-tile--busy' : ''}`}
                        disabled={busy}
                        onClick={() => void run(() => moveOrder(locale, order.id, table.id))}
                      >
                        <strong>{table.label}</strong>
                        <small>
                          {table.occupied_by
                            ? t('restaurant.tables.occupied', {
                                number: String(table.occupied_by.number),
                              })
                            : t('restaurant.tables.free')}
                        </small>
                      </button>
                    </li>
                  ))}
              </ul>
            )
          ) : others === null ? (
            <LoadingState t={t} rows={2} />
          ) : others.length === 0 ? (
            <p className="medical-muted">{t('restaurant.join.none')}</p>
          ) : (
            <>
              <p className="medical-muted">
                {t('restaurant.join.merge_help', { number: String(order.number) })}
              </p>
              <ul className="table-actions__orders">
                {others.map((other) => (
                  <li key={other.id}>
                    <span>
                      <strong>
                        {other.table
                          ? t('restaurant.table_short', { label: other.table.label })
                          : ''}{' '}
                        · #{other.number}
                      </strong>
                      <StatusBadge t={t} status={other.status} type={other.type} />
                    </span>
                    <span>{other.totals ? money(other.totals.total, me, locale) : ''}</span>
                    <Button
                      size="sm"
                      loading={busy}
                      onClick={() => void run(() => mergeOrders(locale, order.id, other.id))}
                    >
                      {t('restaurant.join.add')}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
