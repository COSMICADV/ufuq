'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  bringBack,
  cancelOnline,
  giveRider,
  loadOnlineOrders,
  loadRiders,
  loadSettlement,
  markDelivered,
  markReady,
  pickLine,
  settleRider,
  startPicking,
  takeOut,
} from '../../lib/online';
import type {
  OnlineLine,
  OnlineOrder,
  OnlineStatus,
  PayKind,
  Rider,
  Settlement,
  SettlementPreview,
} from '../../lib/online';
import {
  fromMinor,
  isMoneyText,
  isQuantityText,
  loadCatalogue,
  minor,
  newKey,
} from '../../lib/supermarket';
import type { CatalogueProduct, SupermarketMe } from '../../lib/supermarket';
import { Badge, Button, EmptyState, Field, Input, Modal, Select } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';

import {
  allows,
  BranchSelect,
  moneyText,
  productName,
  quantityText,
  StoreGate,
  useStoreBranch,
  when,
} from './supermarket-parts';
import type { Surface } from './supermarket-parts';

const COLUMNS: readonly OnlineStatus[] = [
  'placed',
  'picking',
  'ready',
  'out_for_delivery',
  'delivered',
];
const TONE: Readonly<Record<OnlineStatus, 'info' | 'warning' | 'success' | 'danger'>> = {
  placed: 'warning',
  picking: 'info',
  ready: 'info',
  out_for_delivery: 'info',
  delivered: 'success',
  settled: 'success',
  cancelled: 'danger',
};

/** `/…/online` — the branch's online orders: picking, riders, and riders' cash. */
export function SupermarketOnline({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.online.title')}
      description={t('supermarket.online.help')}
      need={['online.pick', 'online.manage', 'online.settle']}
    >
      {(me) => <Board me={me} locale={locale} t={t} />}
    </StoreGate>
  );
}

function Board({
  me,
  locale,
  t,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const [branch, chooseBranch] = useStoreBranch(me);
  const branchId = branch?.id ?? null;
  const [tab, setTab] = useState<'board' | 'done' | 'cash'>(
    allows(me, 'online.pick') || allows(me, 'online.manage') ? 'board' : 'cash',
  );
  const [orders, setOrders] = useState<readonly OnlineOrder[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = useCallback(() => {
    if (tab === 'cash') return;
    loadOnlineOrders(locale, tab === 'done' ? 'done' : 'active', branchId).then(
      (value) => {
        setOrders(value);
        setError(null);
      },
      (e: unknown) => setError(e instanceof ApiError ? e : new ApiError(0, null)),
    );
  }, [locale, tab, branchId]);
  useEffect(() => {
    setOrders(null);
    refresh();
    // New orders arrive from the page: the board looks again every 15 seconds.
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const current = orders?.find((o) => o.id === open) ?? null;
  const tabs = [
    ...(allows(me, 'online.pick') || allows(me, 'online.manage')
      ? (['board', 'done'] as const)
      : []),
    ...(allows(me, 'online.settle') ? (['cash'] as const) : []),
  ];
  return (
    <div className="online">
      <div className="online__bar">
        <BranchSelect t={t} me={me} branch={branch} onChange={chooseBranch} />
        <div className="store-tabs" role="tablist" aria-label={t('supermarket.online.title')}>
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(`supermarket.online.tab_${k}`)}
            </button>
          ))}
        </div>
      </div>
      {tab === 'cash' ? (
        <RiderCash me={me} locale={locale} t={t} branchId={branchId} />
      ) : error ? (
        <ErrorState t={t} error={error} onRetry={refresh} />
      ) : !orders ? (
        <LoadingState t={t} rows={6} />
      ) : orders.length === 0 ? (
        <EmptyState
          title={t(tab === 'done' ? 'supermarket.online.none_done' : 'supermarket.online.none')}
          description={t('supermarket.online.none_help')}
          action={null}
        />
      ) : tab === 'done' ? (
        <ul className="online__list">
          {orders.map((o) => (
            <OrderCard
              key={o.id}
              o={o}
              me={me}
              locale={locale}
              t={t}
              onOpen={() => setOpen(o.id)}
            />
          ))}
        </ul>
      ) : (
        <div className="online__columns">
          {COLUMNS.map((status) => {
            const here = orders.filter((o) => o.status === status);
            return (
              <section
                key={status}
                className="online__column"
                aria-label={t(`supermarket.online.status_${status}`)}
              >
                <h2>
                  {t(`supermarket.online.status_${status}`)} <span>{here.length}</span>
                </h2>
                <ul className="online__list">
                  {here.map((o) => (
                    <OrderCard
                      key={o.id}
                      o={o}
                      me={me}
                      locale={locale}
                      t={t}
                      onOpen={() => setOpen(o.id)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {current ? (
        <OrderDialog
          me={me}
          locale={locale}
          t={t}
          order={current}
          onChange={(next) =>
            setOrders((list) => (list ?? []).map((o) => (o.id === next.id ? next : o)))
          }
          onClose={() => {
            setOpen(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function OrderCard({
  o,
  me,
  locale,
  t,
  onOpen,
}: {
  readonly o: OnlineOrder;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly onOpen: () => void;
}): React.JSX.Element {
  return (
    <li>
      <button type="button" className="online__card" onClick={onOpen}>
        <span className="online__card-head">
          <strong>#{o.number}</strong>
          <Badge tone={TONE[o.status]}>{t(`supermarket.online.status_${o.status}`)}</Badge>
        </span>
        <span>{o.customer.name}</span>
        <small>
          {t('supermarket.online.lines', { count: String(o.lines.length) })} ·{' '}
          {moneyText(o.total, me, locale)} · {t(`supermarket.online.pay_${o.paid_by ?? o.payment}`)}
        </small>
        <small>{when(o.placed_at, me, locale)}</small>
        {o.rider ? <small>{t('supermarket.online.rider_is', { name: o.rider.name })}</small> : null}
      </button>
    </li>
  );
}

function OrderDialog({
  me,
  locale,
  t,
  order,
  onChange,
  onClose,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly order: OnlineOrder;
  readonly onChange: (order: OnlineOrder) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [riders, setRiders] = useState<readonly Rider[]>([]);
  const [riderId, setRiderId] = useState(order.rider?.id ?? '');
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const manage = allows(me, 'online.manage');
  const pick = allows(me, 'online.pick');
  useEffect(() => {
    if (manage && order.status === 'ready')
      loadRiders(locale, order.branch.id).then(setRiders, () => setRiders([]));
  }, [manage, locale, order.status, order.branch.id]);
  const run = async (step: () => Promise<OnlineOrder>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await step());
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        const mapped = issueKeys(error);
        setProblem(
          mapped.lines === 'validation.not_picked'
            ? t('supermarket.online.pick_all_first')
            : mapped.lines === 'validation.empty'
              ? t('supermarket.online.nothing_packed')
              : t('supermarket.online.check'),
        );
      } else if (error instanceof ApiError && error.status === 409) {
        setProblem(t('supermarket.online.changed'));
      } else setProblem(t('supermarket.online.failed'));
    }
    setBusy(false);
  };
  return (
    <Modal
      open
      title={t('supermarket.online.order_title', { number: String(order.number) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
    >
      <div className="online__detail">
        <p>
          <Badge tone={TONE[order.status]}>{t(`supermarket.online.status_${order.status}`)}</Badge>{' '}
          {order.sale
            ? t('supermarket.online.sold_as', { number: String(order.sale.number) })
            : null}
        </p>
        <dl className="online__who">
          <div>
            <dt>{t('supermarket.online.customer')}</dt>
            <dd>
              {order.customer.name} ·{' '}
              <a href={`tel:+${order.customer.phone}`} dir="ltr">
                +{order.customer.phone}
              </a>
            </dd>
          </div>
          <div>
            <dt>{t('supermarket.online.address')}</dt>
            <dd>{order.address}</dd>
          </div>
          {order.note ? (
            <div>
              <dt>{t('supermarket.online.note')}</dt>
              <dd>{order.note}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t('supermarket.online.payment')}</dt>
            <dd>{t(`supermarket.online.pay_${order.paid_by ?? order.payment}`)}</dd>
          </div>
          {order.cancel_reason ? (
            <div>
              <dt>{t('supermarket.online.cancel_reason')}</dt>
              <dd>{order.cancel_reason}</dd>
            </div>
          ) : null}
        </dl>
        <ul className="online__lines">
          {order.lines.map((line) => (
            <PickRow
              key={line.id}
              me={me}
              locale={locale}
              t={t}
              order={order}
              line={line}
              editable={pick && order.status === 'picking'}
              onChange={onChange}
            />
          ))}
        </ul>
        <dl className="online__totals">
          <div>
            <dt>{t('supermarket.online.subtotal')}</dt>
            <dd>{moneyText(order.subtotal, me, locale)}</dd>
          </div>
          <div>
            <dt>{t('supermarket.online.delivery_fee')}</dt>
            <dd>{moneyText(order.delivery_fee, me, locale)}</dd>
          </div>
          <div className="online__grand">
            <dt>{t('supermarket.online.total')}</dt>
            <dd>{moneyText(order.total, me, locale)}</dd>
          </div>
        </dl>
        {problem ? (
          <p className="store-failure" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="online__actions">
          {pick && (order.status === 'placed' || order.status === 'ready') ? (
            <Button
              variant={order.status === 'placed' ? 'primary' : 'secondary'}
              loading={busy}
              onClick={() => void run(() => startPicking(locale, order.id))}
            >
              {t(
                order.status === 'placed'
                  ? 'supermarket.online.start_picking'
                  : 'supermarket.online.repick',
              )}
            </Button>
          ) : null}
          {pick && order.status === 'picking' ? (
            <Button loading={busy} onClick={() => void run(() => markReady(locale, order.id))}>
              {t('supermarket.online.packed')}
            </Button>
          ) : null}
          {manage && order.status === 'ready' ? (
            <>
              <Field label={t('supermarket.online.rider')}>
                <Select value={riderId} onChange={(e) => setRiderId(e.target.value)}>
                  <option value="">{t('supermarket.online.choose_rider')}</option>
                  {riders.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.out
                        ? t('supermarket.online.rider_busy', { name: r.name, count: String(r.out) })
                        : r.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                disabled={!riderId}
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    const given = await giveRider(locale, order.id, riderId);
                    return takeOut(locale, given.id);
                  })
                }
              >
                {t('supermarket.online.send_out')}
              </Button>
              {riders.length === 0 ? (
                <p className="store-muted">{t('supermarket.online.no_riders')}</p>
              ) : null}
            </>
          ) : null}
          {manage && order.status === 'out_for_delivery' ? (
            <>
              <Button
                loading={busy}
                onClick={() => void run(() => markDelivered(locale, order.id, order.payment))}
              >
                {t('supermarket.online.delivered')}
              </Button>
              <Button
                variant="secondary"
                loading={busy}
                onClick={() => void run(() => bringBack(locale, order.id))}
              >
                {t('supermarket.online.came_back')}
              </Button>
            </>
          ) : null}
          {manage && ['placed', 'picking', 'ready', 'out_for_delivery'].includes(order.status) ? (
            cancelling ? (
              <>
                <Field label={t('supermarket.online.cancel_reason')}>
                  <Input
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
                <Button
                  variant="destructive"
                  disabled={reason.trim().length < 2}
                  loading={busy}
                  onClick={() => void run(() => cancelOnline(locale, order.id, reason.trim()))}
                >
                  {t('supermarket.online.cancel_confirm')}
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setCancelling(true)}>
                {t('supermarket.online.cancel')}
              </Button>
            )
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/** One line while picking: what was packed, a swap after calling, or missing. */
function PickRow({
  me,
  locale,
  t,
  order,
  line,
  editable,
  onChange,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly order: OnlineOrder;
  readonly line: OnlineLine;
  readonly editable: boolean;
  readonly onChange: (order: OnlineOrder) => void;
}): React.JSX.Element {
  const [quantity, setQuantity] = useState(
    quantityText(line.picked_quantity ?? line.quantity, 'en'),
  );
  const [swapping, setSwapping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const send = async (body: { quantity: string; product_id?: string }): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      onChange(await pickLine(locale, order.id, line.id, body));
      setSwapping(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const name = line.swap
    ? `${productName(line.swap, locale)} (${t('supermarket.online.instead_of', { name: productName(line, locale) })})`
    : productName(line, locale);
  return (
    <li className={`online__line online__line--${line.state}`}>
      <div>
        <strong>{name}</strong>
        <small>
          {t('supermarket.online.asked', {
            quantity: quantityText(line.quantity, locale),
            unit: line.unit,
          })}
          {line.picked_quantity !== null && line.state !== 'missing'
            ? ` · ${t('supermarket.online.packed_qty', { quantity: quantityText(line.picked_quantity, locale) })}`
            : ''}
        </small>
      </div>
      <Badge
        tone={
          line.state === 'missing' ? 'danger' : line.state === 'waiting' ? 'warning' : 'success'
        }
      >
        {t(`supermarket.online.line_${line.state}`)}
      </Badge>
      <span className="online__charge">{moneyText(line.charge, me, locale)}</span>
      {editable ? (
        <div className="online__pick">
          <Input
            value={quantity}
            inputMode="decimal"
            dir="ltr"
            aria-label={t('supermarket.online.packed_label')}
            onChange={(e) => setQuantity(e.target.value)}
          />
          <Button
            size="sm"
            disabled={busy || !isQuantityText(quantity)}
            onClick={() => void send({ quantity })}
          >
            {t('supermarket.online.pick_ok')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => setSwapping((s) => !s)}
          >
            {t('supermarket.online.swap')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void send({ quantity: '0' })}
          >
            {t('supermarket.online.missing')}
          </Button>
          {failed ? (
            <small className="store-failure" role="alert">
              {t('supermarket.online.failed')}
            </small>
          ) : null}
          {swapping ? (
            <SwapPicker
              locale={locale}
              t={t}
              me={me}
              onPick={(product) =>
                void send({
                  quantity: isQuantityText(quantity) && quantity !== '0' ? quantity : '1',
                  product_id: product.id,
                })
              }
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function SwapPicker({
  locale,
  t,
  me,
  onPick,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly onPick: (product: CatalogueProduct) => void;
}): React.JSX.Element {
  const [all, setAll] = useState<readonly CatalogueProduct[]>([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    loadCatalogue(locale).then(setAll, () => setAll([]));
  }, [locale]);
  const found = useMemo(() => {
    const text = q.trim().toLocaleLowerCase();
    if (!text) return [];
    return all
      .filter(
        (p) =>
          p.name_en.toLocaleLowerCase().includes(text) ||
          p.name_ar.includes(text) ||
          p.sku.toLocaleLowerCase().includes(text),
      )
      .slice(0, 8);
  }, [all, q]);
  return (
    <div className="online__swap">
      <p className="store-muted">{t('supermarket.online.swap_help')}</p>
      <Input
        value={q}
        placeholder={t('supermarket.online.swap_search')}
        aria-label={t('supermarket.online.swap_search')}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul>
        {found.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)}>
              {productName(p, locale)} · {moneyText(p.price, me, locale)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** At the till: a rider hands in the cash for their delivered orders. */
function RiderCash({
  me,
  locale,
  t,
  branchId,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
  readonly branchId: string | null;
}): React.JSX.Element {
  const [riders, setRiders] = useState<readonly Rider[] | null>(null);
  const [riderId, setRiderId] = useState('');
  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<Settlement | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newKey());
  useEffect(() => {
    loadRiders(locale, branchId).then(setRiders, () => setRiders([]));
  }, [locale, branchId]);
  useEffect(() => {
    setPreview(null);
    setProblem(null);
    if (!riderId) return;
    loadSettlement(locale, riderId).then(
      (value) => {
        setPreview(value);
        setCounted(value.expected_cash);
      },
      (error: unknown) =>
        setProblem(
          error instanceof ApiError && error.code === 'SHIFT_REQUIRED'
            ? t('supermarket.online.open_till_first')
            : t('supermarket.online.failed'),
        ),
    );
  }, [locale, riderId, t]);
  if (!riders) return <LoadingState t={t} rows={3} />;
  const difference =
    preview && isMoneyText(counted) ? minor(counted) - minor(preview.expected_cash) : null;
  const settle = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    setProblem(null);
    try {
      setDone(
        await settleRider(locale, {
          client_key: key.current,
          rider_id: riderId,
          counted_cash: counted,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      );
      key.current = newKey();
      setRiderId('');
      setNote('');
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.status === 422 && error.fields.note
          ? t('supermarket.online.note_needed')
          : error instanceof ApiError && error.code === 'SHIFT_REQUIRED'
            ? t('supermarket.online.open_till_first')
            : t('supermarket.online.failed'),
      );
    }
    setBusy(false);
  };
  return (
    <section className="store-card online__cash">
      <h2>{t('supermarket.online.cash_title')}</h2>
      <p className="store-muted">{t('supermarket.online.cash_help')}</p>
      {done ? (
        <p role="status" className="online__done">
          {t('supermarket.online.settled', {
            name: done.rider.name,
            count: String(done.orders.length),
            difference: moneyText(done.difference, me, locale),
          })}
        </p>
      ) : null}
      <Field label={t('supermarket.online.rider')}>
        <Select value={riderId} onChange={(e) => setRiderId(e.target.value)}>
          <option value="">{t('supermarket.online.choose_rider')}</option>
          {riders.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
      {preview ? (
        preview.orders.length === 0 ? (
          <p className="store-muted">{t('supermarket.online.nothing_to_settle')}</p>
        ) : (
          <>
            <ul className="online__settle-list">
              {preview.orders.map((o) => (
                <li key={o.id}>
                  <span>#{o.number}</span>
                  <span>{t(`supermarket.online.pay_${o.paid_by}`)}</span>
                  <strong>{moneyText(o.total, me, locale)}</strong>
                </li>
              ))}
            </ul>
            <dl className="online__totals">
              <div>
                <dt>{t('supermarket.online.expected_cash')}</dt>
                <dd>{moneyText(preview.expected_cash, me, locale)}</dd>
              </div>
              <div>
                <dt>{t('supermarket.online.card_total')}</dt>
                <dd>{moneyText(preview.card_total, me, locale)}</dd>
              </div>
            </dl>
            <Field label={t('supermarket.online.counted')}>
              <Input
                value={counted}
                inputMode="decimal"
                dir="ltr"
                onChange={(e) => setCounted(e.target.value)}
              />
            </Field>
            {difference !== null && difference !== 0n ? (
              <>
                <p className="store-failure">
                  {t('supermarket.online.difference', {
                    amount: moneyText(fromMinor(difference), me, locale),
                  })}
                </p>
                <Field label={t('supermarket.online.why')}>
                  <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
                </Field>
              </>
            ) : null}
            <Button
              loading={busy}
              disabled={
                !isMoneyText(counted) || (difference !== null && difference !== 0n && !note.trim())
              }
              onClick={() => void settle()}
            >
              {t('supermarket.online.take_cash')}
            </Button>
          </>
        )
      ) : null}
      {problem ? (
        <p className="store-failure" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

/** `/…/deliveries` — the rider's own run, on their phone. */
export function MyDeliveries({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.deliveries.title')}
      description={t('supermarket.deliveries.help')}
      need="online.deliver"
    >
      {(me) => <Run me={me} locale={locale} t={t} />}
    </StoreGate>
  );
}

function Run({
  me,
  locale,
  t,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const [orders, setOrders] = useState<readonly OnlineOrder[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = useCallback(() => {
    loadOnlineOrders(locale, 'mine', null).then(
      (value) => {
        setOrders(value);
        setError(null);
      },
      (e: unknown) => setError(e instanceof ApiError ? e : new ApiError(0, null)),
    );
  }, [locale]);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 20_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const run = async (id: string, step: () => Promise<OnlineOrder>): Promise<void> => {
    setBusy(id);
    try {
      const next = await step();
      setOrders((list) => (list ?? []).map((o) => (o.id === next.id ? next : o)));
    } catch {
      refresh();
    }
    setBusy(null);
  };
  if (error) return <ErrorState t={t} error={error} onRetry={refresh} />;
  if (!orders) return <LoadingState t={t} rows={4} />;
  if (orders.length === 0)
    return (
      <EmptyState
        title={t('supermarket.deliveries.none')}
        description={t('supermarket.deliveries.none_help')}
        action={null}
      />
    );
  const toCollect = orders
    .filter((o) => o.status === 'delivered' && o.paid_by === 'cash')
    .reduce((sum, o) => sum + minor(o.total), 0n);
  return (
    <div className="deliveries">
      <p className="deliveries__cash">
        {t('supermarket.deliveries.holding', {
          amount: moneyText(fromMinor(toCollect), me, locale),
        })}
      </p>
      <ul className="deliveries__list">
        {orders.map((o) => (
          <li key={o.id} className="deliveries__card">
            <div className="online__card-head">
              <strong>#{o.number}</strong>
              <Badge tone={TONE[o.status]}>{t(`supermarket.online.status_${o.status}`)}</Badge>
            </div>
            <strong>{o.customer.name}</strong>
            <a href={`tel:+${o.customer.phone}`} dir="ltr" className="deliveries__phone">
              +{o.customer.phone}
            </a>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}`}
              target="_blank"
              rel="noreferrer"
            >
              {o.address}
            </a>
            {o.note ? <small>{o.note}</small> : null}
            <p className="deliveries__collect">
              {o.status === 'delivered'
                ? t('supermarket.deliveries.collected', {
                    amount: moneyText(o.total, me, locale),
                    how: t(`supermarket.online.pay_${o.paid_by ?? o.payment}`),
                  })
                : t('supermarket.deliveries.collect', {
                    amount: moneyText(o.total, me, locale),
                    how: t(`supermarket.online.pay_${o.payment}`),
                  })}
            </p>
            <div className="online__actions">
              {o.status === 'ready' ? (
                <Button
                  loading={busy === o.id}
                  onClick={() => void run(o.id, () => takeOut(locale, o.id))}
                >
                  {t('supermarket.deliveries.take')}
                </Button>
              ) : null}
              {o.status === 'out_for_delivery' ? (
                <>
                  {(['cash', 'card'] as const satisfies readonly PayKind[]).map((kind) => (
                    <Button
                      key={kind}
                      variant={kind === o.payment ? 'primary' : 'secondary'}
                      loading={busy === o.id}
                      onClick={() => void run(o.id, () => markDelivered(locale, o.id, kind))}
                    >
                      {t(`supermarket.deliveries.delivered_${kind}`)}
                    </Button>
                  ))}
                  <Button
                    variant="ghost"
                    loading={busy === o.id}
                    onClick={() => void run(o.id, () => bringBack(locale, o.id))}
                  >
                    {t('supermarket.online.came_back')}
                  </Button>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
