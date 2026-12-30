'use client';

import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import {
  loadReservations,
  localParts,
  nextStatuses,
  saveReservation,
  setReservationStatus,
  shiftDay,
} from '../../lib/growth';
import type { Reservation, ReservationStatus } from '../../lib/growth';
import { loadTables } from '../../lib/restaurant';
import type { RestaurantMe, Table } from '../../lib/restaurant';
import { Badge, Button, EmptyState, Field, Input, Modal, Select, Textarea } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import {
  BranchPicker,
  canDo,
  RestaurantGate,
  restaurantBase,
  useWorkBranch,
} from './restaurant-parts';
import type { Surface } from './restaurant-parts';

const TONE: Readonly<Record<ReservationStatus, 'info' | 'success' | 'cancelled' | 'danger'>> = {
  booked: 'info',
  seated: 'success',
  done: 'cancelled',
  cancelled: 'cancelled',
  no_show: 'danger',
};

/** `/…/reservations` — the branch's book: who is coming, when, and to which table. */
export function RestaurantReservations({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.book.title')}
      description={t('restaurant.book.help')}
      crumbs={[
        { label: t('restaurant.nav.home'), href: restaurantBase(locale, surface) },
        { label: t('restaurant.book.title') },
      ]}
      need="tables.view"
    >
      {(me) => <Book t={t} locale={locale} me={me} />}
    </RestaurantGate>
  );
}

function Book({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element | null {
  const [branch, chooseBranch] = useWorkBranch(me);
  const today = localParts(new Date(), me.time_zone).date;
  const [date, setDate] = useState(today);
  const branchId = branch?.id ?? '';
  const load = useCallback(
    (signal: AbortSignal) =>
      branchId ? loadReservations(locale, branchId, date, signal) : Promise.resolve([]),
    [locale, branchId, date],
  );
  const list = useResource(load);
  const [editing, setEditing] = useState<Reservation | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const change = canDo(me, 'orders.create');
  if (!branch) return null;
  const move = async (row: Reservation, status: ReservationStatus): Promise<void> => {
    setBusy(row.id);
    setProblem(null);
    try {
      await setReservationStatus(locale, row.id, status);
      list.reload();
    } catch (error) {
      setProblem(
        t(
          error instanceof ApiError && error.fields.table_id
            ? 'restaurant.book.table_taken'
            : 'restaurant.save_failed',
        ),
      );
    }
    setBusy(null);
  };
  return (
    <>
      <div className="pos__toolbar">
        <BranchPicker t={t} me={me} branch={branch} onChange={chooseBranch} />
        <Button variant="secondary" size="sm" onClick={() => setDate(shiftDay(date, -1))}>
          {t('restaurant.book.day_before')}
        </Button>
        <Input
          type="date"
          dir="ltr"
          className="growth-date"
          aria-label={t('restaurant.book.date')}
          value={date}
          onChange={(e) => {
            if (e.target.value) setDate(e.target.value);
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => setDate(shiftDay(date, 1))}>
          {t('restaurant.book.day_after')}
        </Button>
        {date !== today ? (
          <Button variant="ghost" size="sm" onClick={() => setDate(today)}>
            {t('restaurant.book.today')}
          </Button>
        ) : null}
        {change ? (
          <Button size="sm" onClick={() => setEditing('new')}>
            {t('restaurant.book.add')}
          </Button>
        ) : null}
      </div>
      <h2 className="growth-day">
        {formatDate(new Date(`${date}T12:00:00Z`), { locale, timeZone: 'UTC' })}
      </h2>
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={3} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : list.state.value.length === 0 ? (
        <EmptyState
          title={t('restaurant.book.none')}
          description={t('restaurant.book.none_help')}
          action={null}
        />
      ) : (
        <ul className="book restaurant-card">
          {list.state.value.map((row) => (
            <li key={row.id} className={`book__row book__row--${row.status}`}>
              <bdi dir="ltr" className="book__time">
                {localParts(new Date(row.starts_at), me.time_zone).time}
              </bdi>
              <span className="book__who">
                <strong>{row.name}</strong>
                <small className="growth-sub">
                  {t('restaurant.book.guests_count', { count: String(row.guests) })}
                  {' · '}
                  {row.table
                    ? t('restaurant.table_short', { label: row.table.label })
                    : t('restaurant.book.no_table')}
                  {' · '}
                  <a href={`tel:${row.phone.replace(/[^+0-9]/g, '')}`}>
                    <bdi dir="ltr">{row.phone}</bdi>
                  </a>
                </small>
                {row.note ? <small className="book__note">{row.note}</small> : null}
              </span>
              <Badge tone={TONE[row.status]}>{t(`restaurant.book.status_${row.status}`)}</Badge>
              {change ? (
                <span className="pos__toolbar">
                  {nextStatuses(row.status).map((status) => (
                    <Button
                      key={status}
                      size="sm"
                      variant={status === 'seated' ? 'primary' : 'secondary'}
                      disabled={busy === row.id}
                      onClick={() => void move(row, status)}
                    >
                      {t(`restaurant.book.do_${status}`)}
                    </Button>
                  ))}
                  {row.status === 'booked' ? (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(row)}>
                      {t('restaurant.edit')}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <BookingDialog
          t={t}
          locale={locale}
          me={me}
          branchId={branch.id}
          date={date}
          booking={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(row) => {
            setEditing(null);
            const day = localParts(new Date(row.starts_at), me.time_zone).date;
            if (day === date) list.reload();
            else setDate(day);
          }}
        />
      ) : null}
    </>
  );
}

function BookingDialog({
  t,
  locale,
  me,
  branchId,
  date,
  booking,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
  readonly date: string;
  readonly booking: Reservation | null;
  readonly onClose: () => void;
  readonly onSaved: (row: Reservation) => void;
}): React.JSX.Element {
  const [tables, setTables] = useState<readonly Table[]>([]);
  useEffect(() => {
    loadTables(locale, branchId).then(setTables, () => undefined);
  }, [locale, branchId]);
  const [form, setForm] = useState(() => {
    const at = booking ? localParts(new Date(booking.starts_at), me.time_zone) : null;
    return {
      name: booking?.name ?? '',
      phone: booking?.phone ?? '',
      guests: String(booking?.guests ?? 2),
      date: at?.date ?? date,
      time: at?.time ?? '20:00',
      minutes: booking
        ? String((Date.parse(booking.ends_at) - Date.parse(booking.starts_at)) / 60_000)
        : '120',
      table: booking?.table?.id ?? '',
      note: booking?.note ?? '',
    };
  });
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const guests = Number.parseInt(form.guests, 10);
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!form.name.trim()) problems.name = t('validation.required');
    if (form.phone.trim().length < 5) problems.phone = t('validation.required');
    if (!Number.isInteger(guests) || guests < 1 || guests > 500)
      problems.guests = t('validation.invalid');
    if (!form.date || !form.time) problems.date = t('validation.required');
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    try {
      onSaved(
        await saveReservation(locale, booking?.id ?? null, {
          branch_id: branchId,
          table_id: form.table || null,
          name: form.name.trim(),
          phone: form.phone.trim(),
          guests,
          date: form.date,
          time: form.time,
          minutes: Number(form.minutes),
          note: form.note.trim() || null,
        }),
      );
    } catch (error) {
      const fields = error instanceof ApiError ? error.fields : {};
      setErrors({
        ...(fields.table_id ? { table: t('restaurant.book.table_taken') } : {}),
        ...(fields.date ? { date: t('restaurant.book.past') } : {}),
        ...(fields.phone ? { phone: t('validation.invalid') } : {}),
        ...(fields.table_id || fields.date || fields.phone
          ? {}
          : { form: t('restaurant.save_failed') }),
      });
      setBusy(false);
    }
  };
  const lengths = ['60', '90', '120', '150', '180', '240'];
  return (
    <Modal
      open
      title={t(booking ? 'restaurant.book.edit' : 'restaurant.book.add')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            {t('restaurant.save')}
          </Button>
        </>
      }
    >
      <div className="restaurant-form">
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.pos.customer_name')}
            required
            {...(errors.name ? { error: errors.name } : {})}
          >
            <Input
              value={form.name}
              maxLength={120}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field
            label={t('restaurant.pos.customer_phone')}
            required
            {...(errors.phone ? { error: errors.phone } : {})}
          >
            <Input
              value={form.phone}
              maxLength={40}
              inputMode="tel"
              dir="ltr"
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
          </Field>
        </div>
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.book.date')}
            required
            {...(errors.date ? { error: errors.date } : {})}
          >
            <Input
              type="date"
              dir="ltr"
              value={form.date}
              onChange={(e) => setForm({ ...form, date: e.target.value })}
            />
          </Field>
          <Field label={t('restaurant.book.time')} required>
            <Input
              type="time"
              dir="ltr"
              value={form.time}
              onChange={(e) => setForm({ ...form, time: e.target.value })}
            />
          </Field>
        </div>
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.book.guests')}
            required
            {...(errors.guests ? { error: errors.guests } : {})}
          >
            <Input
              value={form.guests}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setForm({ ...form, guests: e.target.value })}
            />
          </Field>
          <Field label={t('restaurant.book.length')}>
            <Select
              value={form.minutes}
              onChange={(e) => setForm({ ...form, minutes: e.target.value })}
            >
              {(lengths.includes(form.minutes) ? lengths : [form.minutes, ...lengths]).map((m) => (
                <option key={m} value={m}>
                  {t('restaurant.book.minutes', { count: m })}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={t('restaurant.pos.table')} {...(errors.table ? { error: errors.table } : {})}>
          <Select value={form.table} onChange={(e) => setForm({ ...form, table: e.target.value })}>
            <option value="">{t('restaurant.book.no_table')}</option>
            {tables.map((table) => (
              <option key={table.id} value={table.id}>
                {t('restaurant.table_short', { label: table.label })} ·{' '}
                {t('restaurant.tables.seats', { count: String(table.seats) })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('restaurant.pay.note_optional')}>
          <Textarea
            rows={2}
            maxLength={300}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
        </Field>
        {errors.form ? (
          <p className="pos__failure" role="alert">
            {errors.form}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
