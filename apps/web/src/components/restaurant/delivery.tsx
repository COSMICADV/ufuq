'use client';

import { createTranslator, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  assignRider,
  cashDifference,
  columnOf,
  deliveredAtDoor,
  loadMenuOnlineSettings,
  loadRiders,
  riderCash,
  roadStep,
  saveMenuOnlineSettings,
  settleRider,
} from '../../lib/menu-online';
import type {
  DeliveryColumn,
  DeliveryOrder,
  DoorPay,
  MenuOnlineSettings,
  Rider,
  RiderCash,
} from '../../lib/menu-online';
import { shopLink } from '../../lib/online';
import { fromMinor, isMoney, newClientKey, soldLines, toMinor } from '../../lib/restaurant';
import type { RestaurantMe } from '../../lib/restaurant';
import { Badge, Button, Field, Input, Modal, Select, Toggle } from '../design-system';

import { DeliverySetup } from './delivery-setup';
import {
  BranchPicker,
  canDo,
  clock,
  lineDetail,
  ListState,
  LiveIndicator,
  minutesSince,
  RestaurantGate,
  useLiveOrders,
  useNow,
  useWorkBranch,
} from './restaurant-parts';
import type { Surface } from './restaurant-parts';

function cash(amount: string, me: RestaurantMe, locale: Locale): string {
  return formatMoney(amount, me.currency, { locale, showDecimals: true });
}

function failureText(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return t('restaurant.delivery.changed');
    if (error.status === 403) return t('restaurant.delivery.not_yours');
  }
  return t('restaurant.delivery.failed');
}

const COLUMNS: readonly DeliveryColumn[] = ['kitchen', 'waiting', 'road', 'cash'];

/** `/…/restaurant-delivery` — the delivery screen: riders, the road, and the riders' cash. */
export function RestaurantDelivery({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.delivery.title')}
      description={t('restaurant.delivery.help')}
      need={['delivery.manage', 'payments.take']}
      wide
    >
      {(me) => <DeliveryBoard locale={locale} t={t} me={me} />}
    </RestaurantGate>
  );
}

function DeliveryBoard({
  locale,
  t,
  me,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [branch, chooseBranch] = useWorkBranch(me);
  const [tab, setTab] = useState<'board' | 'page' | 'setup'>('board');
  const branchId = branch?.id ?? null;
  const live = useLiveOrders(locale, 'delivery', branchId);
  const [riders, setRiders] = useState<readonly Rider[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [handIn, setHandIn] = useState<Rider | null>(null);
  const now = useNow();
  const manage = canDo(me, 'delivery.manage');

  const loadRiderList = useCallback(() => {
    if (!branchId) return;
    loadRiders(locale, branchId).then(setRiders, () => setRiders([]));
  }, [locale, branchId]);
  useEffect(loadRiderList, [loadRiderList, live.orders]);

  const act = async (order: DeliveryOrder, run: () => Promise<unknown>): Promise<void> => {
    setBusy(order.id);
    setFailure(null);
    try {
      await run();
    } catch (error) {
      setFailure(`#${String(order.number)}: ${failureText(t, error)}`);
    } finally {
      setBusy(null);
      live.reload();
    }
  };

  return (
    <div className="delivery">
      <div className="pos__toolbar">
        <BranchPicker t={t} me={me} branch={branch} onChange={chooseBranch} />
        <LiveIndicator t={t} live={live.live} />
        {me.owner ? (
          <div className="restaurant-tabs" role="tablist">
            {(['board', 'page', 'setup'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`restaurant-chip${tab === key ? ' is-on' : ''}`}
                onClick={() => setTab(key)}
              >
                {t(`restaurant.delivery.tab_${key}`)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {tab === 'page' && me.owner ? (
        <OrderPageSettings locale={locale} t={t} />
      ) : tab === 'setup' && me.owner && branchId ? (
        <DeliverySetup t={t} locale={locale} me={me} branchId={branchId} />
      ) : (
        <>
          {failure ? (
            <p className="pos__failure" role="alert">
              {failure}
            </p>
          ) : null}
          {riders.length === 0 && manage ? (
            <p className="medical-callout">{t('restaurant.delivery.no_riders')}</p>
          ) : null}
          <ListState
            t={t}
            orders={live.orders}
            error={live.error}
            onRetry={live.reload}
            empty={{
              title: t('restaurant.delivery.empty_title'),
              help: t('restaurant.delivery.empty_help'),
            }}
          >
            {(all) => {
              const orders = all as readonly DeliveryOrder[];
              return (
                <div className="delivery__columns">
                  {COLUMNS.map((column) => {
                    const mine = orders.filter((o) => columnOf(o) === column);
                    return (
                      <section key={column} aria-label={t(`restaurant.delivery.column.${column}`)}>
                        <h2 className="handover__heading">
                          {t(`restaurant.delivery.column.${column}`)}{' '}
                          <span className="kds__count">{mine.length}</span>
                        </h2>
                        {column === 'cash' ? (
                          <CashColumn
                            t={t}
                            me={me}
                            locale={locale}
                            orders={mine}
                            onHandIn={setHandIn}
                          />
                        ) : mine.length === 0 ? (
                          <p className="kds__none">{t('restaurant.delivery.none')}</p>
                        ) : (
                          mine.map((order) => (
                            <DeliveryTicket
                              key={order.id}
                              t={t}
                              me={me}
                              locale={locale}
                              order={order}
                              now={now}
                              riders={riders}
                              busy={busy === order.id}
                              manage={manage}
                              onRider={(riderId) =>
                                void act(order, () => assignRider(locale, order.id, riderId))
                              }
                              onStep={(step) =>
                                void act(order, () => roadStep(locale, order.id, step))
                              }
                              onDelivered={(paidBy) =>
                                void act(order, () => deliveredAtDoor(locale, order.id, paidBy))
                              }
                            />
                          ))
                        )}
                      </section>
                    );
                  })}
                </div>
              );
            }}
          </ListState>
        </>
      )}
      {handIn ? (
        <RiderCashDialog
          t={t}
          me={me}
          locale={locale}
          rider={handIn}
          onClose={() => setHandIn(null)}
          onDone={() => {
            setHandIn(null);
            live.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function OrderHead({
  t,
  me,
  locale,
  order,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly order: DeliveryOrder;
}): React.JSX.Element {
  return (
    <>
      <header className="ticket__head">
        <strong className="ticket__number">#{order.number}</strong>
        {order.channel === 'online' ? (
          <Badge tone="info">{t('restaurant.delivery.online')}</Badge>
        ) : null}
        <span className="ticket__time">{clock(order.created_at, locale)}</span>
      </header>
      <p className="handover__who">
        {[order.customer_name, order.customer_phone].filter(Boolean).join(' · ')}
        {order.delivery_address ? (
          <small>{[order.zone?.name, order.delivery_address].filter(Boolean).join(' · ')}</small>
        ) : null}
      </p>
      <ul className="ticket__lines">
        {soldLines(order).map((line) => {
          const detail = lineDetail(line);
          return (
            <li key={line.id}>
              <span className="ticket__qty">{line.quantity}×</span>
              <span>
                <strong>{line.name}</strong>
                {detail ? <small>{detail}</small> : null}
              </span>
            </li>
          );
        })}
      </ul>
      {order.totals ? (
        <p className="delivery__due">
          <strong>{cash(order.totals.total, me, locale)}</strong>{' '}
          {order.pay_on ? <small>{t(`restaurant.delivery.pay_on_${order.pay_on}`)}</small> : null}
        </p>
      ) : null}
    </>
  );
}

function DeliveryTicket({
  t,
  me,
  locale,
  order,
  now,
  riders,
  busy,
  manage,
  onRider,
  onStep,
  onDelivered,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly order: DeliveryOrder;
  readonly now: number;
  readonly riders: readonly Rider[];
  readonly busy: boolean;
  readonly manage: boolean;
  readonly onRider: (riderId: string) => void;
  readonly onStep: (step: 'out' | 'back') => void;
  readonly onDelivered: (paidBy: DoorPay) => void;
}): React.JSX.Element {
  const column = columnOf(order);
  return (
    <article className={`ticket ticket--delivery${column === 'road' ? ' ticket--ready' : ''}`}>
      <OrderHead t={t} me={me} locale={locale} order={order} />
      {column === 'road' && order.out_at ? (
        <p className="handover__who">
          {t('restaurant.delivery.out_for', {
            name: order.rider?.name ?? '',
            count: String(minutesSince(order.out_at, now)),
          })}
        </p>
      ) : null}
      {manage && column !== 'road' ? (
        <label className="delivery__rider">
          <span>{t('restaurant.delivery.rider')}</span>
          <Select
            value={order.rider?.id ?? ''}
            disabled={busy}
            onChange={(e) => e.target.value && onRider(e.target.value)}
          >
            <option value="">{t('restaurant.delivery.choose_rider')}</option>
            {riders.map((r) => (
              <option key={r.id} value={r.id}>
                {r.out
                  ? t('restaurant.delivery.rider_busy', { name: r.name, count: String(r.out) })
                  : r.name}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {manage ? (
        <footer className="ticket__actions">
          {column === 'waiting' ? (
            <Button loading={busy} disabled={!order.rider} onClick={() => onStep('out')}>
              {t('restaurant.delivery.send_out')}
            </Button>
          ) : null}
          {column === 'road' ? (
            <>
              <Button loading={busy} onClick={() => onDelivered('cash')}>
                {t('restaurant.delivery.delivered_cash')}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => onDelivered('card')}>
                {t('restaurant.delivery.delivered_card')}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => onStep('back')}>
                {t('restaurant.delivery.back')}
              </Button>
            </>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}

function CashColumn({
  t,
  me,
  locale,
  orders,
  onHandIn,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly orders: readonly DeliveryOrder[];
  readonly onHandIn: (rider: Rider) => void;
}): React.JSX.Element {
  if (orders.length === 0) return <p className="kds__none">{t('restaurant.delivery.no_cash')}</p>;
  const byRider = new Map<string, { rider: Rider; orders: DeliveryOrder[] }>();
  for (const o of orders) {
    if (!o.rider) continue;
    const entry = byRider.get(o.rider.id) ?? { rider: { ...o.rider, out: 0 }, orders: [] };
    entry.orders.push(o);
    byRider.set(o.rider.id, entry);
  }
  return (
    <ul className="delivery__cash">
      {[...byRider.values()].map(({ rider, orders: list }) => (
        <li key={rider.id}>
          <span>
            <strong>{rider.name}</strong>
            <small>
              {list
                .map(
                  (o) =>
                    `#${String(o.number)} ${o.totals ? cash(o.totals.total, me, locale) : ''} · ${t(`restaurant.delivery.paid_${o.paid_by ?? 'cash'}`)}`,
                )
                .join(' — ')}
            </small>
          </span>
          {canDo(me, 'payments.take') ? (
            <Button size="sm" onClick={() => onHandIn(rider)}>
              {t('restaurant.delivery.hand_in')}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function RiderCashDialog({
  t,
  me,
  locale,
  rider,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly rider: Rider;
  readonly onClose: () => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [preview, setPreview] = useState<RiderCash | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'no_shift' | 'error'>('loading');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const key = useRef(newClientKey());
  useEffect(() => {
    riderCash(locale, rider.id).then(
      (value) => {
        setPreview(value);
        setCounted(value.expected_cash);
        setState('ready');
      },
      (error: unknown) =>
        setState(error instanceof ApiError && error.status === 409 ? 'no_shift' : 'error'),
    );
  }, [locale, rider.id]);
  const diff = preview && isMoney(counted) ? cashDifference(counted, preview.expected_cash) : 0n;
  const settle = async (): Promise<void> => {
    if (!preview) return;
    const problems: Record<string, string> = {};
    if (!isMoney(counted)) problems.counted = t('restaurant.delivery.bad_amount');
    if (diff !== 0n && !note.trim()) problems.note = t('restaurant.delivery.note_needed');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      await settleRider(locale, {
        client_key: key.current,
        rider_id: rider.id,
        counted_cash: counted.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onDone();
    } catch (error) {
      const mapped = error instanceof ApiError ? issueKeys(error) : {};
      if (mapped.note) setErrors({ note: t('restaurant.delivery.note_needed') });
      else if (mapped.rider_id) setErrors({ counted: t('restaurant.delivery.nothing_left') });
      else setErrors({ counted: failureText(t, error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('restaurant.delivery.hand_in_title', { name: rider.name })}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        state === 'ready' ? (
          <Button loading={busy} onClick={() => void settle()}>
            {t('restaurant.delivery.hand_in_confirm')}
          </Button>
        ) : null
      }
    >
      {state === 'loading' ? <p aria-busy="true">{t('restaurant.delivery.loading')}</p> : null}
      {state === 'no_shift' ? (
        <p className="medical-callout">{t('restaurant.delivery.open_shift_first')}</p>
      ) : null}
      {state === 'error' ? <p role="alert">{t('restaurant.delivery.failed')}</p> : null}
      {preview && state === 'ready' ? (
        <div className="delivery__handin">
          <ul className="handover__list">
            {preview.orders.map((o) => (
              <li key={o.id}>
                <strong>#{o.number}</strong>
                <span>{cash(o.due, me, locale)}</span>
                <small>{t(`restaurant.delivery.paid_${o.paid_by}`)}</small>
              </li>
            ))}
          </ul>
          <dl className="shop__totals">
            <div>
              <dt>{t('restaurant.delivery.expected_cash')}</dt>
              <dd>{cash(preview.expected_cash, me, locale)}</dd>
            </div>
            <div>
              <dt>{t('restaurant.delivery.card_total')}</dt>
              <dd>{cash(preview.card_total, me, locale)}</dd>
            </div>
          </dl>
          <Field
            label={t('restaurant.delivery.counted')}
            required
            {...(errors.counted ? { error: errors.counted } : {})}
          >
            <Input
              value={counted}
              inputMode="decimal"
              dir="ltr"
              onChange={(e) => setCounted(e.target.value)}
            />
          </Field>
          {diff !== 0n ? (
            <p className={diff < 0n ? 'pos__failure' : 'medical-callout'} role="status">
              {t(diff < 0n ? 'restaurant.delivery.short_by' : 'restaurant.delivery.over_by', {
                amount: cash(fromMinor(diff < 0n ? -diff : diff), me, locale),
              })}
            </p>
          ) : null}
          <Field
            label={t('restaurant.delivery.note')}
            {...(diff !== 0n ? { required: true } : {})}
            {...(errors.note ? { error: errors.note } : {})}
          >
            <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}

/** The owner: each branch's order page — on or off, delivery and pickup, fee, smallest order, link. */
function OrderPageSettings({
  locale,
  t,
}: {
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const [rows, setRows] = useState<readonly MenuOnlineSettings[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    loadMenuOnlineSettings(locale).then(setRows, () => setFailed(true));
  }, [locale]);
  useEffect(load, [load]);
  if (failed)
    return (
      <div className="restaurant-error" role="alert">
        <p>{t('restaurant.load_failed')}</p>
        <Button variant="secondary" size="sm" onClick={load}>
          {t('restaurant.retry')}
        </Button>
      </div>
    );
  if (!rows) return <p aria-busy="true">{t('restaurant.delivery.loading')}</p>;
  return (
    <div className="delivery__pages">
      <p className="medical-muted">{t('restaurant.delivery.page_help')}</p>
      {rows.map((row) => (
        <PageRow key={row.branch.id} t={t} locale={locale} row={row} onSaved={setRows} />
      ))}
    </div>
  );
}

function PageRow({
  t,
  locale,
  row,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly row: MenuOnlineSettings;
  readonly onSaved: (rows: readonly MenuOnlineSettings[]) => void;
}): React.JSX.Element {
  const [form, setForm] = useState({
    enabled: row.enabled,
    delivery: row.delivery,
    pickup: row.pickup,
    delivery_fee: row.delivery_fee,
    min_order: row.min_order,
    note: row.note ?? '',
  });
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const link =
    row.slug && typeof window !== 'undefined'
      ? shopLink(window.location.origin, locale, row.slug)
      : null;
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!isMoney(form.delivery_fee)) problems.delivery_fee = t('restaurant.delivery.bad_amount');
    if (!isMoney(form.min_order)) problems.min_order = t('restaurant.delivery.bad_amount');
    if (form.enabled && !form.delivery && !form.pickup)
      problems.pickup = t('restaurant.delivery.one_mode');
    setErrors(problems);
    setSaved(false);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      onSaved(
        await saveMenuOnlineSettings(locale, row.branch.id, {
          ...form,
          delivery_fee: form.delivery_fee.trim(),
          min_order: form.min_order.trim(),
          note: form.note.trim() || null,
        }),
      );
      setSaved(true);
    } catch (error) {
      const mapped = error instanceof ApiError ? issueKeys(error) : {};
      setErrors(
        mapped.pickup
          ? { pickup: t('restaurant.delivery.one_mode') }
          : { note: t('restaurant.delivery.failed') },
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="delivery__page">
      <h3>{row.branch.name}</h3>
      <Toggle
        label={t('restaurant.delivery.page_on')}
        checked={form.enabled}
        onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
      />
      <div className="delivery__modes">
        <Toggle
          label={t('restaurant.delivery.take_delivery')}
          checked={form.delivery}
          onChange={(e) => setForm({ ...form, delivery: e.target.checked })}
        />
        <Toggle
          label={t('restaurant.delivery.take_pickup')}
          checked={form.pickup}
          onChange={(e) => setForm({ ...form, pickup: e.target.checked })}
        />
      </div>
      {errors.pickup ? (
        <p className="pos__failure" role="alert">
          {errors.pickup}
        </p>
      ) : null}
      <div className="delivery__fields">
        <Field
          label={t('restaurant.delivery.fee')}
          {...(errors.delivery_fee ? { error: errors.delivery_fee } : {})}
        >
          <Input
            value={form.delivery_fee}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setForm({ ...form, delivery_fee: e.target.value })}
          />
        </Field>
        <Field
          label={t('restaurant.delivery.min_order')}
          {...(errors.min_order ? { error: errors.min_order } : {})}
        >
          <Input
            value={form.min_order}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setForm({ ...form, min_order: e.target.value })}
          />
        </Field>
      </div>
      <Field
        label={t('restaurant.delivery.page_note')}
        {...(errors.note ? { error: errors.note } : {})}
      >
        <Input
          value={form.note}
          maxLength={300}
          placeholder={t('restaurant.delivery.page_note_hint')}
          onChange={(e) => setForm({ ...form, note: e.target.value })}
        />
      </Field>
      {link && row.enabled ? (
        <p className="delivery__link">
          <code dir="ltr">{link}</code>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(link).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? t('restaurant.delivery.copied') : t('restaurant.delivery.copy')}
          </Button>
          <a
            className="button button--ghost button--sm"
            href={link}
            target="_blank"
            rel="noreferrer"
          >
            <span>{t('restaurant.delivery.open_page')}</span>
          </a>
        </p>
      ) : null}
      <footer className="delivery__save">
        <Button loading={busy} onClick={() => void save()}>
          {t('restaurant.delivery.save')}
        </Button>
        {saved ? <span role="status">{t('restaurant.delivery.saved')}</span> : null}
      </footer>
    </section>
  );
}

/** `/app/rides` — the rider's own orders: take them out, deliver, and see the cash to hand in. */
export function MyRides({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.rides.title')}
      description={t('restaurant.rides.help')}
      need="delivery.ride"
    >
      {(me) => <Rides locale={locale} t={t} me={me} />}
    </RestaurantGate>
  );
}

function Rides({
  locale,
  t,
  me,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [branch] = useWorkBranch(me);
  const live = useLiveOrders(locale, 'rides', branch?.id ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const now = useNow();
  const act = async (order: DeliveryOrder, run: () => Promise<unknown>): Promise<void> => {
    setBusy(order.id);
    setFailure(null);
    try {
      await run();
    } catch (error) {
      setFailure(`#${String(order.number)}: ${failureText(t, error)}`);
    } finally {
      setBusy(null);
      live.reload();
    }
  };
  return (
    <div className="rides">
      <div className="pos__toolbar">
        <LiveIndicator t={t} live={live.live} />
      </div>
      {failure ? (
        <p className="pos__failure" role="alert">
          {failure}
        </p>
      ) : null}
      <ListState
        t={t}
        orders={live.orders}
        error={live.error}
        onRetry={live.reload}
        empty={{ title: t('restaurant.rides.empty_title'), help: t('restaurant.rides.empty_help') }}
      >
        {(all) => {
          const orders = all as readonly DeliveryOrder[];
          const holding = orders.filter((o) => columnOf(o) === 'cash');
          const active = orders.filter((o) => columnOf(o) !== 'cash');
          const owed = holding
            .filter((o) => (o.paid_by ?? 'cash') === 'cash')
            .reduce((sum, o) => sum + toMinor(o.totals?.total ?? '0'), 0n);
          return (
            <div className="rides__list">
              {active.map((order) => {
                const column = columnOf(order);
                return (
                  <article key={order.id} className="ticket ticket--delivery">
                    <OrderHead t={t} me={me} locale={locale} order={order} />
                    {column === 'kitchen' ? (
                      <p className="kds__none">{t('restaurant.rides.cooking')}</p>
                    ) : null}
                    {column === 'road' && order.out_at ? (
                      <p className="handover__who">
                        {t('restaurant.rides.out_since', {
                          count: String(minutesSince(order.out_at, now)),
                        })}
                      </p>
                    ) : null}
                    <footer className="ticket__actions">
                      {column === 'waiting' ? (
                        <Button
                          size="lg"
                          loading={busy === order.id}
                          onClick={() => void act(order, () => roadStep(locale, order.id, 'out'))}
                        >
                          {t('restaurant.rides.take_out')}
                        </Button>
                      ) : null}
                      {column === 'road' ? (
                        <>
                          <Button
                            size="lg"
                            loading={busy === order.id}
                            onClick={() =>
                              void act(order, () => deliveredAtDoor(locale, order.id, 'cash'))
                            }
                          >
                            {t('restaurant.delivery.delivered_cash')}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={busy === order.id}
                            onClick={() =>
                              void act(order, () => deliveredAtDoor(locale, order.id, 'card'))
                            }
                          >
                            {t('restaurant.delivery.delivered_card')}
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={busy === order.id}
                            onClick={() =>
                              void act(order, () => roadStep(locale, order.id, 'back'))
                            }
                          >
                            {t('restaurant.delivery.back')}
                          </Button>
                        </>
                      ) : null}
                    </footer>
                  </article>
                );
              })}
              {holding.length ? (
                <section className="rides__cash" aria-label={t('restaurant.rides.cash_title')}>
                  <h2 className="handover__heading">{t('restaurant.rides.cash_title')}</h2>
                  <p>
                    {t('restaurant.rides.cash_help', {
                      amount: cash(fromMinor(owed), me, locale),
                      count: String(holding.length),
                    })}
                  </p>
                </section>
              ) : null}
            </div>
          );
        }}
      </ListState>
    </div>
  );
}
