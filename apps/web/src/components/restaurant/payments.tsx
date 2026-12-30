'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { createTranslator } from '@ufuq/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import {
  closeShift,
  fromMinor,
  isMoney,
  itemsShare,
  loadCurrentShift,
  loadPaymentMethods,
  loadReasons,
  loadShifts,
  newClientKey,
  openShift,
  payOrder,
  refundOrder,
  savePaymentMethod,
  saveReason,
  toMinor,
  soldLines,
} from '../../lib/restaurant';
import type {
  Order,
  PaymentKind,
  PaymentMethod,
  PaymentStatus,
  Reason,
  ReasonKind,
  RestaurantMe,
  Shift,
} from '../../lib/restaurant';
import { Badge, Button, Field, Input, Modal, Select, Toggle } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { DiscountLimitPanel } from './discounts';
import { canDo, clock, money, RestaurantGate, restaurantBase } from './restaurant-parts';
import type { Surface } from './restaurant-parts';

/**
 * Phase R3 — money at the counter.
 *
 *   - ShiftBar: the cashier's drawer. Open it with the starting cash, close
 *     it by counting; the server works out what it should hold.
 *   - PaymentSection: an order's payments and refunds, and the forms to
 *     take or give back money (split bills: pay part, then the rest).
 *   - RestaurantPayments: the owner's page for payment methods, reasons and
 *     the shift history.
 *
 * Every amount is checked again by the server; these screens only guide.
 */

const STATUS_TONE: Readonly<Record<PaymentStatus, 'cancelled' | 'warning' | 'success' | 'danger'>> =
  {
    unpaid: 'danger',
    partial: 'warning',
    paid: 'success',
    partially_refunded: 'warning',
    refunded: 'cancelled',
  };

export function PaymentBadge({
  t,
  status,
}: {
  readonly t: Translator;
  readonly status: PaymentStatus;
}): React.JSX.Element {
  return <Badge tone={STATUS_TONE[status]}>{t(`restaurant.pay.status.${status}`)}</Badge>;
}

function failureText(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'SHIFT_REQUIRED') return t('restaurant.pay.shift_required');
    if (error.code === 'SHIFT_ALREADY_OPEN') return t('restaurant.shift.already_open');
    if (error.status === 422 && error.fields.amount?.includes('too_large'))
      return t('restaurant.pay.amount_too_large');
    if (error.status === 422 && error.fields.note) return t('restaurant.pay.reason_required');
    if (error.status === 422) return t('restaurant.pay.check_amount');
  }
  return t('restaurant.orders.action_failed');
}

/** Like toMinor, but keeps a leading minus (a shortage, a refund). */
export function signedMinor(value: string): bigint {
  const trimmed = value.trim();
  return trimmed.startsWith('-') ? -toMinor(trimmed.slice(1)) : toMinor(trimmed);
}

/** Tell the shift bar that money moved, so its drawer total is current. */
function moneyMoved(): void {
  window.dispatchEvent(new Event('restaurant:money'));
}

function moneyInput(value: string): boolean {
  return isMoney(value.trim()) && toMinor(value.trim()) >= 0n;
}

// ---------------------------------------------------------------------------
// The cashier's shift
// ---------------------------------------------------------------------------

export function ShiftBar({
  locale,
  t,
  me,
  branchId,
  onChange,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  /** The branch a new shift opens at (the owner's chosen branch). */
  readonly branchId: string | null;
  readonly onChange?: (shift: Shift | null) => void;
}): React.JSX.Element | null {
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);
  const [dialog, setDialog] = useState<'open' | 'close' | null>(null);
  const allowed = canDo(me, 'shifts.use');

  const refresh = useCallback(() => {
    if (!allowed) return;
    loadCurrentShift(locale).then(
      (value) => {
        setShift(value);
        onChange?.(value);
      },
      () => setShift(null),
    );
  }, [allowed, locale, onChange]);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    window.addEventListener('restaurant:money', refresh);
    return () => window.removeEventListener('restaurant:money', refresh);
  }, [refresh]);

  if (!allowed || shift === undefined) return null;
  return (
    <>
      <div className={`shift-bar${shift ? ' shift-bar--open' : ''}`} role="status">
        {shift ? (
          <>
            <span className="shift-bar__dot" aria-hidden="true" />
            <span>
              {t('restaurant.shift.open_since', {
                time: clock(shift.opened_at, locale),
                branch: shift.branch.name,
              })}
            </span>
            <span className="shift-bar__cash">
              {t('restaurant.shift.drawer', { amount: money(shift.expected_cash, me, locale) })}
            </span>
            <Button size="sm" variant="secondary" onClick={() => setDialog('close')}>
              {t('restaurant.shift.close')}
            </Button>
          </>
        ) : (
          <>
            <span>{t('restaurant.shift.none')}</span>
            <Button size="sm" onClick={() => setDialog('open')}>
              {t('restaurant.shift.open')}
            </Button>
          </>
        )}
      </div>
      {dialog === 'open' ? (
        <OpenShiftDialog
          locale={locale}
          t={t}
          branchId={branchId}
          onClose={() => setDialog(null)}
          onOpened={(value) => {
            setDialog(null);
            setShift(value);
            onChange?.(value);
          }}
        />
      ) : null}
      {dialog === 'close' && shift ? (
        <CloseShiftDialog
          locale={locale}
          t={t}
          me={me}
          shift={shift}
          onClose={() => {
            setDialog(null);
            refresh();
          }}
        />
      ) : null}
    </>
  );
}

function OpenShiftDialog({
  locale,
  t,
  branchId,
  onClose,
  onOpened,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly branchId: string | null;
  readonly onClose: () => void;
  readonly onOpened: (shift: Shift) => void;
}): React.JSX.Element {
  const [cash, setCash] = useState('0.00');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    if (!moneyInput(cash)) {
      setProblem(t('restaurant.pay.check_amount'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      onOpened(
        await openShift(locale, {
          opening_cash: fromMinor(toMinor(cash.trim())),
          ...(branchId ? { branch_id: branchId } : {}),
        }),
      );
    } catch (error) {
      setProblem(failureText(t, error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('restaurant.shift.open_title')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
    >
      <div className="pay-form">
        <p className="medical-muted">{t('restaurant.shift.open_help')}</p>
        <Field label={t('restaurant.shift.opening_cash')} {...(problem ? { error: problem } : {})}>
          <Input
            autoFocus
            dir="ltr"
            inputMode="decimal"
            value={cash}
            onChange={(e) => setCash(e.target.value)}
          />
        </Field>
        <div className="pos__actions">
          <Button variant="ghost" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit()}>
            {t('restaurant.shift.open')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function CloseShiftDialog({
  locale,
  t,
  me,
  shift,
  onClose,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly shift: Shift;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closed, setClosed] = useState<Shift | null>(null);
  const submit = async (): Promise<void> => {
    if (!moneyInput(counted)) {
      setProblem(t('restaurant.pay.check_amount'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      setClosed(
        await closeShift(locale, shift.id, {
          counted_cash: fromMinor(toMinor(counted.trim())),
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      );
    } catch (error) {
      setProblem(failureText(t, error));
    } finally {
      setBusy(false);
    }
  };
  const shown = closed ?? shift;
  return (
    <Modal
      open
      title={t(closed ? 'restaurant.shift.closed_title' : 'restaurant.shift.close_title')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
    >
      <div className="pay-form">
        <ShiftSummary locale={locale} t={t} me={me} shift={shown} />
        {closed ? (
          <>
            <DifferenceLine locale={locale} t={t} me={me} shift={closed} />
            <div className="pos__actions">
              <Button onClick={onClose}>{t('restaurant.close')}</Button>
            </div>
          </>
        ) : (
          <>
            <Field
              label={t('restaurant.shift.counted_cash')}
              helper={t('restaurant.shift.counted_help')}
              {...(problem ? { error: problem } : {})}
            >
              <Input
                autoFocus
                dir="ltr"
                inputMode="decimal"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
              />
            </Field>
            <Field label={t('restaurant.shift.note')}>
              <Input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <div className="pos__actions">
              <Button variant="ghost" onClick={onClose}>
                {t('restaurant.cancel')}
              </Button>
              <Button loading={busy} onClick={() => void submit()}>
                {t('restaurant.shift.close')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function ShiftSummary({
  locale,
  t,
  me,
  shift,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly shift: Shift;
}): React.JSX.Element {
  return (
    <dl className="shift-summary">
      <div>
        <dt>{t('restaurant.shift.opening_cash')}</dt>
        <dd>{money(shift.opening_cash, me, locale)}</dd>
      </div>
      {shift.by_method.map((m) => (
        <div key={m.method_id}>
          <dt>
            {m.name}
            {m.refunded !== '0.00' ? (
              <small>
                {t('restaurant.shift.refunded_part', { amount: money(m.refunded, me, locale) })}
              </small>
            ) : null}
          </dt>
          <dd>{money(m.net, me, locale)}</dd>
        </div>
      ))}
      <div>
        <dt>{t('restaurant.shift.orders')}</dt>
        <dd>{String(shift.totals.orders)}</dd>
      </div>
      <div className="shift-summary__total">
        <dt>{t('restaurant.shift.expected_cash')}</dt>
        <dd>{money(shift.expected_cash, me, locale)}</dd>
      </div>
    </dl>
  );
}

function DifferenceLine({
  locale,
  t,
  me,
  shift,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly shift: Shift;
}): React.JSX.Element | null {
  if (shift.difference === null || shift.counted_cash === null) return null;
  const diff = signedMinor(shift.difference);
  const key = diff === 0n ? 'balanced' : diff < 0n ? 'short' : 'over';
  return (
    <p className={`shift-diff shift-diff--${key}`} role="status">
      {t(`restaurant.shift.diff_${key}`, {
        counted: money(shift.counted_cash, me, locale),
        amount: money(fromMinor(diff < 0n ? -diff : diff), me, locale),
      })}
    </p>
  );
}

// ---------------------------------------------------------------------------
// An order's payments
// ---------------------------------------------------------------------------

export function PaymentSection({
  locale,
  t,
  me,
  order,
  onOrder,
  startOpen = false,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly order: Order;
  readonly onOrder: (order: Order) => void;
  /** Open the payment form straight away (the POS, just after an order). */
  readonly startOpen?: boolean;
}): React.JSX.Element | null {
  const [methods, setMethods] = useState<readonly PaymentMethod[] | null>(null);
  const [mode, setMode] = useState<'pay' | 'refund' | null>(startOpen ? 'pay' : null);
  const payment = order.payment;

  useEffect(() => {
    if (!canDo(me, 'payments.take') && !canDo(me, 'payments.refund')) return;
    loadPaymentMethods(locale).then(setMethods, () => setMethods([]));
  }, [locale, me]);

  if (!payment || !order.totals) return null;
  const due = toMinor(payment.due);
  const net = toMinor(payment.paid) - toMinor(payment.refunded);
  const canPay = canDo(me, 'payments.take') && order.status !== 'cancelled' && due > 0n;
  const canRefund = canDo(me, 'payments.refund') && net > 0n;

  return (
    <section className="pay-section" aria-label={t('restaurant.pay.title')}>
      <div className="pay-section__head">
        <h3 className="order-detail__subhead">{t('restaurant.pay.title')}</h3>
        <PaymentBadge t={t} status={payment.status} />
      </div>
      <dl className="pay-section__sums">
        <div>
          <dt>{t('restaurant.pay.paid')}</dt>
          <dd>{money(fromMinor(net), me, locale)}</dd>
        </div>
        <div>
          <dt>{t('restaurant.pay.due')}</dt>
          <dd className={due > 0n ? 'pay-section__due' : undefined}>
            {money(payment.due, me, locale)}
          </dd>
        </div>
      </dl>
      {payment.lines.length > 0 ? (
        <ul className="pay-lines">
          {payment.lines.map((line) => (
            <li key={line.id} className={line.type === 'refund' ? 'pay-lines__refund' : undefined}>
              <span>{clock(line.at, locale)}</span>
              <span>
                {line.type === 'refund'
                  ? t('restaurant.pay.refund_line', { method: line.method })
                  : line.method}
                {line.reason ? <small>{line.reason}</small> : null}
              </span>
              <span className="pay-lines__amount">{money(line.amount, me, locale)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {mode === 'pay' && methods ? (
        <PayForm
          locale={locale}
          t={t}
          me={me}
          order={order}
          methods={methods}
          onDone={(next) => {
            onOrder(next);
            if (!next.payment || toMinor(next.payment.due) === 0n) setMode(null);
          }}
          onCancel={() => setMode(null)}
        />
      ) : mode === 'refund' && methods ? (
        <RefundForm
          locale={locale}
          t={t}
          me={me}
          order={order}
          onDone={(next) => {
            onOrder(next);
            setMode(null);
          }}
          onCancel={() => setMode(null)}
        />
      ) : (
        <div className="pos__actions pay-section__actions">
          {canRefund ? (
            <Button variant="secondary" size="sm" onClick={() => setMode('refund')}>
              {t('restaurant.pay.refund')}
            </Button>
          ) : null}
          {canPay ? (
            <Button size="sm" disabled={!methods} onClick={() => setMode('pay')}>
              {t('restaurant.pay.take', { amount: money(payment.due, me, locale) })}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

function PayForm({
  locale,
  t,
  me,
  order,
  methods,
  onDone,
  onCancel,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly order: Order;
  readonly methods: readonly PaymentMethod[];
  readonly onDone: (order: Order) => void;
  readonly onCancel: () => void;
}): React.JSX.Element {
  const due = order.payment?.due ?? '0.00';
  const active = methods.filter((m) => m.active);
  const [methodId, setMethodId] = useState(active[0]?.id ?? '');
  const [amount, setAmount] = useState(due);
  const [received, setReceived] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Splitting by item: how many of each line this payment covers; null: by amount.
  const [picked, setPicked] = useState<ReadonlyMap<string, number> | null>(null);
  const units = soldLines(order).reduce((sum, l) => sum + l.quantity, 0);
  // One key per payment being taken: a retry cannot take it twice.
  const key = useRef(newClientKey());
  const method = active.find((m) => m.id === methodId);

  // By item, the next guest's share starts empty; by amount, at what is left.
  useEffect(() => setAmount(picked ? '0.00' : due), [due]);
  const pick = (next: ReadonlyMap<string, number> | null): void => {
    setPicked(next);
    setProblem(null);
    setAmount(next === null ? due : fromMinor(itemsShare(order, next)));
  };

  const change = useMemo(() => {
    if (method?.kind !== 'cash' || !moneyInput(received) || !moneyInput(amount)) return null;
    const diff = toMinor(received.trim()) - toMinor(amount.trim());
    return diff >= 0n ? fromMinor(diff) : null;
  }, [method, received, amount]);

  const submit = async (): Promise<void> => {
    if (!moneyInput(amount) || toMinor(amount.trim()) <= 0n) {
      setProblem(t('restaurant.pay.check_amount'));
      return;
    }
    if (toMinor(amount.trim()) > toMinor(due)) {
      setProblem(t('restaurant.pay.amount_too_large'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const next = await payOrder(locale, order.id, {
        client_key: key.current,
        method_id: methodId,
        amount: fromMinor(toMinor(amount.trim())),
        ...(picked
          ? {
              items: [...picked]
                .filter(([, quantity]) => quantity > 0)
                .map(([item_id, quantity]) => ({ item_id, quantity })),
            }
          : {}),
      });
      setPicked((current) => (current ? new Map() : null));
      key.current = newClientKey();
      setReceived('');
      moneyMoved();
      onDone(next);
    } catch (error) {
      setProblem(failureText(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pay-form">
      <div className="pay-methods" role="radiogroup" aria-label={t('restaurant.pay.method')}>
        {active.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={m.id === methodId}
            className={`pay-methods__option${m.id === methodId ? ' is-selected' : ''}`}
            onClick={() => setMethodId(m.id)}
          >
            {m.name}
          </button>
        ))}
      </div>
      {units > 1 ? (
        <div className="pay-methods" role="radiogroup" aria-label={t('restaurant.pay.split_title')}>
          {([false, true] as const).map((byItem) => (
            <button
              key={String(byItem)}
              type="button"
              role="radio"
              aria-checked={byItem === (picked !== null)}
              className={`pay-methods__option${byItem === (picked !== null) ? ' is-selected' : ''}`}
              onClick={() => pick(byItem ? new Map() : null)}
            >
              {t(byItem ? 'restaurant.pay.by_item' : 'restaurant.pay.by_amount')}
            </button>
          ))}
        </div>
      ) : null}
      {picked ? (
        <ul className="pay-items">
          {soldLines(order).map((line) => {
            const left = line.quantity - (line.paid_quantity ?? 0);
            const take = picked.get(line.id) ?? 0;
            const set = (quantity: number): void => pick(new Map(picked).set(line.id, quantity));
            return (
              <li key={line.id}>
                <span>
                  {line.name}
                  <small>
                    {left === 0
                      ? t('restaurant.pay.item_paid')
                      : t('restaurant.pay.item_left', { count: String(left) })}
                  </small>
                </span>
                <span className="pos__qty">
                  <button
                    type="button"
                    aria-label={t('restaurant.pos.less')}
                    disabled={take === 0}
                    onClick={() => set(take - 1)}
                  >
                    −
                  </button>
                  <span aria-live="polite">{take}</span>
                  <button
                    type="button"
                    aria-label={t('restaurant.pos.more')}
                    disabled={take >= left}
                    onClick={() => set(take + 1)}
                  >
                    +
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="pay-form__row">
        <Field
          label={t('restaurant.pay.amount')}
          helper={t(picked ? 'restaurant.pay.items_help' : 'restaurant.pay.split_help')}
        >
          <Input
            dir="ltr"
            inputMode="decimal"
            readOnly={picked !== null}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        {method?.kind === 'cash' ? (
          <Field
            label={t('restaurant.pay.received')}
            helper={
              change !== null
                ? t('restaurant.pay.change', { amount: money(change, me, locale) })
                : t('restaurant.pay.received_help')
            }
          >
            <Input
              dir="ltr"
              inputMode="decimal"
              value={received}
              onChange={(e) => setReceived(e.target.value)}
            />
          </Field>
        ) : null}
      </div>
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="pos__actions">
        <Button variant="ghost" onClick={onCancel}>
          {t('restaurant.cancel')}
        </Button>
        <Button loading={busy} disabled={!method} onClick={() => void submit()}>
          {t('restaurant.pay.confirm')}
        </Button>
      </div>
    </div>
  );
}

function RefundForm({
  locale,
  t,
  me,
  order,
  onDone,
  onCancel,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly order: Order;
  readonly onDone: (order: Order) => void;
  readonly onCancel: () => void;
}): React.JSX.Element {
  // What each method took on this order, net of refunds: the most it can give back.
  const held = useMemo(() => {
    const map = new Map<string, { name: string; net: bigint }>();
    for (const line of order.payment?.lines ?? []) {
      const entry = map.get(line.method_id) ?? { name: line.method, net: 0n };
      entry.net += signedMinor(line.amount);
      map.set(line.method_id, entry);
    }
    return [...map.entries()].filter(([, v]) => v.net > 0n);
  }, [order.payment]);
  const [methodId, setMethodId] = useState(held[0]?.[0] ?? '');
  const max = held.find(([id]) => id === methodId)?.[1].net ?? 0n;
  const [amount, setAmount] = useState(fromMinor(max));
  const [reasons, setReasons] = useState<readonly Reason[]>([]);
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = useRef(newClientKey());

  useEffect(() => {
    loadReasons(locale, 'refund').then(
      (list) => {
        setReasons(list);
        if (list[0]) setReasonId(list[0].id);
      },
      () => undefined,
    );
  }, [locale]);
  useEffect(() => setAmount(fromMinor(max)), [max]);

  const submit = async (): Promise<void> => {
    if (!moneyInput(amount) || toMinor(amount.trim()) <= 0n) {
      setProblem(t('restaurant.pay.check_amount'));
      return;
    }
    if (toMinor(amount.trim()) > max) {
      setProblem(t('restaurant.pay.amount_too_large'));
      return;
    }
    if (!reasonId && note.trim().length < 2) {
      setProblem(t('restaurant.pay.reason_required'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const next = await refundOrder(locale, order.id, {
        client_key: key.current,
        method_id: methodId,
        amount: fromMinor(toMinor(amount.trim())),
        ...(reasonId ? { reason_id: reasonId } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      moneyMoved();
      onDone(next);
    } catch (error) {
      setProblem(failureText(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pay-form">
      <div className="pay-form__row">
        <Field label={t('restaurant.pay.refund_method')}>
          <Select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            {held.map(([id, v]) => (
              <option key={id} value={id}>
                {`${v.name} — ${money(fromMinor(v.net), me, locale)}`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('restaurant.pay.amount')}>
          <Input
            dir="ltr"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
      </div>
      {reasons.length > 0 ? (
        <Field label={t('restaurant.pay.reason')}>
          <Select value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
            {reasons.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
            <option value="">{t('restaurant.pay.other_reason')}</option>
          </Select>
        </Field>
      ) : null}
      <Field
        label={t(reasonId ? 'restaurant.pay.note_optional' : 'restaurant.pay.reason_text')}
        required={!reasonId}
      >
        <Input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="pos__actions">
        <Button variant="ghost" onClick={onCancel}>
          {t('restaurant.cancel')}
        </Button>
        <Button variant="destructive" loading={busy} onClick={() => void submit()}>
          {t('restaurant.pay.confirm_refund')}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The owner's page: methods, reasons, shifts
// ---------------------------------------------------------------------------

export function RestaurantPayments({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const title = t('restaurant.payments.title');
  return (
    <RestaurantGate
      locale={locale}
      title={title}
      need="owner"
      description={t('restaurant.payments.help')}
      crumbs={[
        {
          label: t('restaurant.home.title'),
          href: `${restaurantBase(locale, surface)}/restaurant`,
        },
        { label: title },
      ]}
    >
      {(me) => <PaymentsScreen locale={locale} t={t} me={me} />}
    </RestaurantGate>
  );
}

function PaymentsScreen({
  locale,
  t,
  me,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  return (
    <div className="payments-page">
      <MethodsPanel locale={locale} t={t} />
      <ReasonsPanel locale={locale} t={t} kind="cancel" />
      <ReasonsPanel locale={locale} t={t} kind="refund" />
      <ReasonsPanel locale={locale} t={t} kind="discount" />
      <DiscountLimitPanel locale={locale} t={t} me={me} />
      <ShiftsPanel locale={locale} t={t} me={me} />
    </div>
  );
}

function MethodsPanel({
  locale,
  t,
}: {
  readonly locale: Locale;
  readonly t: Translator;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadPaymentMethods(locale, signal), [locale]);
  const list = useResource(load);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PaymentKind>('card');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      setName('');
      list.reload();
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.fields.name?.includes('already_taken')
          ? t('restaurant.payments.name_taken')
          : error instanceof ApiError && error.fields.active
            ? t('restaurant.payments.last_method')
            : t('restaurant.save_failed'),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="payments-panel">
      <h2>{t('restaurant.payments.methods')}</h2>
      <p className="medical-muted">{t('restaurant.payments.methods_help')}</p>
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={2} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : (
        <ul className="payments-list">
          {list.state.value.map((m) => (
            <li key={m.id}>
              <strong>{m.name}</strong>
              <span className="medical-muted">{t(`restaurant.payments.kind.${m.kind}`)}</span>
              <Toggle
                label={t('restaurant.payments.active')}
                checked={m.active}
                disabled={busy}
                onChange={(e) => {
                  const active = e.target.checked;
                  void run(() => savePaymentMethod(locale, m.id, { active }));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="payments-add">
        <Field label={t('restaurant.payments.new_method')}>
          <Input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('restaurant.payments.kind_label')}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as PaymentKind)}>
            {(['cash', 'card', 'other'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`restaurant.payments.kind.${k}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Button
          loading={busy}
          disabled={name.trim() === ''}
          onClick={() =>
            void run(() => savePaymentMethod(locale, null, { name: name.trim(), kind }))
          }
        >
          {t('restaurant.payments.add')}
        </Button>
      </div>
      {problem ? <p className="pos__failure">{problem}</p> : null}
    </section>
  );
}

function ReasonsPanel({
  locale,
  t,
  kind,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly kind: ReasonKind;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadReasons(locale, kind, signal),
    [locale, kind],
  );
  const list = useResource(load);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      setName('');
      list.reload();
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.fields.name?.includes('already_taken')
          ? t('restaurant.payments.name_taken')
          : t('restaurant.save_failed'),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="payments-panel">
      <h2>{t(`restaurant.payments.reasons_${kind}`)}</h2>
      <p className="medical-muted">{t(`restaurant.payments.reasons_${kind}_help`)}</p>
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={2} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : list.state.value.length === 0 ? (
        <p className="medical-muted">{t('restaurant.payments.no_reasons')}</p>
      ) : (
        <ul className="payments-list">
          {list.state.value.map((r) => (
            <li key={r.id}>
              <strong>{r.name}</strong>
              <Toggle
                label={t('restaurant.payments.active')}
                checked={r.active}
                disabled={busy}
                onChange={(e) => {
                  const active = e.target.checked;
                  void run(() => saveReason(locale, r.id, { active }));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="payments-add">
        <Field label={t('restaurant.payments.new_reason')}>
          <Input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button
          loading={busy}
          disabled={name.trim().length < 2}
          onClick={() => void run(() => saveReason(locale, null, { kind, name: name.trim() }))}
        >
          {t('restaurant.payments.add')}
        </Button>
      </div>
      {problem ? <p className="pos__failure">{problem}</p> : null}
    </section>
  );
}

function ShiftsPanel({
  locale,
  t,
  me,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadShifts(locale, signal), [locale]);
  const list = useResource(load);
  const [closing, setClosing] = useState<Shift | null>(null);
  const day = (iso: string): string =>
    new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar-EG' : locale, {
      day: 'numeric',
      month: 'short',
    });
  return (
    <section className="payments-panel payments-panel--wide">
      <h2>{t('restaurant.payments.shifts')}</h2>
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={3} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : list.state.value.length === 0 ? (
        <p className="medical-muted">{t('restaurant.payments.no_shifts')}</p>
      ) : (
        <div className="payments-table-wrap">
          <table className="payments-table">
            <thead>
              <tr>
                <th scope="col">{t('restaurant.payments.cashier')}</th>
                <th scope="col">{t('restaurant.payments.branch')}</th>
                <th scope="col">{t('restaurant.payments.when')}</th>
                <th scope="col">{t('restaurant.payments.sales')}</th>
                <th scope="col">{t('restaurant.shift.expected_cash')}</th>
                <th scope="col">{t('restaurant.shift.counted_cash')}</th>
                <th scope="col">{t('restaurant.payments.difference')}</th>
              </tr>
            </thead>
            <tbody>
              {list.state.value.map((s) => {
                const diff = s.difference === null ? null : signedMinor(s.difference);
                return (
                  <tr key={s.id}>
                    <th scope="row">{s.user.name}</th>
                    <td>{s.branch.name}</td>
                    <td>
                      {`${day(s.opened_at)} ${clock(s.opened_at, locale)}`}
                      {s.closed_at ? ` – ${clock(s.closed_at, locale)}` : ''}
                    </td>
                    <td>{money(s.totals.net, me, locale)}</td>
                    <td>{money(s.expected_cash, me, locale)}</td>
                    <td>{s.counted_cash === null ? '—' : money(s.counted_cash, me, locale)}</td>
                    <td>
                      {diff === null ? (
                        <Button size="sm" variant="secondary" onClick={() => setClosing(s)}>
                          {t('restaurant.payments.close_for')}
                        </Button>
                      ) : (
                        <span
                          className={`shift-diff shift-diff--${diff === 0n ? 'balanced' : diff < 0n ? 'short' : 'over'}`}
                        >
                          {money(s.difference ?? '0.00', me, locale)}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {closing ? (
        <CloseShiftDialog
          locale={locale}
          t={t}
          me={me}
          shift={closing}
          onClose={() => {
            setClosing(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}
