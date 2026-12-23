'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  addDays,
  book,
  bookingStep,
  byDay,
  dayLabel,
  findMembers,
  loadRoster,
  loadTimetable,
} from '../../lib/gym';
import type { Booking, GymMe, MemberRow, Session } from '../../lib/gym';
import { Badge, Button, EmptyState, Input, Modal } from '../design-system';

import { GymGate } from './gym-parts';
import type { Surface } from './gym-parts';

/** `/…/gym-classes` — the week's classes; each opens its list of booked members. */
export function GymClasses({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <GymGate
      locale={locale}
      title={t('gym.classes.title')}
      description={t('gym.classes.help')}
      need={['book', 'roster']}
    >
      {(me) => <Week t={t} me={me} locale={locale} />}
    </GymGate>
  );
}

function Week({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const [from, setFrom] = useState(me.today);
  const [sessions, setSessions] = useState<readonly Session[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Session | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    loadTimetable(locale, from).then(setSessions, () => setFailed(true));
  }, [locale, from]);
  useEffect(load, [load]);
  return (
    <>
      <div className="gym-week__nav">
        <Button
          variant="secondary"
          size="sm"
          disabled={from <= me.today}
          onClick={() => setFrom(addDays(from, -7))}
        >
          {t('gym.classes.earlier')}
        </Button>
        <strong>
          {dayLabel(from, locale)} – {dayLabel(addDays(from, 6), locale)}
        </strong>
        <Button variant="secondary" size="sm" onClick={() => setFrom(addDays(from, 7))}>
          {t('gym.classes.later')}
        </Button>
      </div>
      {failed ? (
        <div role="alert">
          <p>{t('gym.failed')}</p>
          <Button variant="secondary" size="sm" onClick={load}>
            {t('action.retry')}
          </Button>
        </div>
      ) : sessions === null ? (
        <p aria-busy="true" className="store-muted">
          {t('gym.loading')}
        </p>
      ) : sessions.length === 0 ? (
        <EmptyState
          title={t('gym.classes.none_title')}
          description={me.owner ? t('gym.classes.none_owner') : t('gym.classes.none_help')}
          action={null}
        />
      ) : (
        <div className="gym-week">
          {byDay(sessions).map((d) => (
            <section key={d.date} className="store-card" aria-label={dayLabel(d.date, locale)}>
              <h2>
                {dayLabel(d.date, locale)}
                {d.date === me.today ? <Badge tone="info">{t('gym.classes.today')}</Badge> : null}
              </h2>
              <ul className="gym-sessions">
                {d.sessions.map((s) => (
                  <li key={`${s.class.id}-${s.on_date}`}>
                    <button type="button" onClick={() => setOpen(s)}>
                      <strong dir="ltr">{s.class.starts_at}</strong>
                      <span>
                        {s.class.name}
                        {s.class.coach ? <small>{s.class.coach.name}</small> : null}
                      </span>
                      <Badge tone={s.booked >= s.class.capacity ? 'danger' : 'success'}>
                        {t('gym.classes.places', {
                          booked: String(s.booked),
                          capacity: String(s.class.capacity),
                        })}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {open ? (
        <RosterDialog
          t={t}
          me={me}
          locale={locale}
          session={open}
          onClose={() => {
            setOpen(null);
            load();
          }}
        />
      ) : null}
    </>
  );
}

function bookingProblem(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    const issue = issueKeys(error).booking?.[0];
    if (issue) return t(`gym.booking.problem.${issue}`);
    if (error.status === 403) return t('gym.not_allowed');
  }
  return t('gym.failed');
}

function RosterDialog({
  t,
  me,
  locale,
  session,
  onClose,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
  readonly session: Session;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [rows, setRows] = useState<readonly Booking[] | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly MemberRow[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canBook = me.actions.includes('book');
  const canMark = me.actions.includes('roster');
  useEffect(() => {
    if (!canMark) {
      setRows([]);
      return;
    }
    loadRoster(locale, session.class.id, session.on_date).then(setRows, () => setRows([]));
  }, [locale, session, canMark]);
  useEffect(() => {
    if (!canBook || query.trim().length < 2) {
      setFound([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      findMembers(locale, query, controller.signal).then(setFound, () => setFound([]));
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [locale, query, canBook]);
  const run = async (id: string, work: () => Promise<Booking[]>): Promise<void> => {
    setBusy(id);
    setProblem(null);
    try {
      setRows(await work());
    } catch (error) {
      setProblem(bookingProblem(t, error));
    } finally {
      setBusy(null);
    }
  };
  const live = (rows ?? []).filter((r) => r.status !== 'cancelled');
  return (
    <Modal
      open
      title={`${session.class.name} · ${dayLabel(session.on_date, locale)} ${session.class.starts_at}`}
      closeLabel={t('action.close')}
      onClose={onClose}
    >
      <div className="gym-roster">
        <p className="store-muted">
          {t('gym.classes.places', {
            booked: String(rows ? live.length : session.booked),
            capacity: String(session.class.capacity),
          })}
          {session.class.coach ? ` · ${session.class.coach.name}` : ''}
        </p>
        {problem ? (
          <p className="store-failure" role="alert">
            {problem}
          </p>
        ) : null}
        {rows === null ? (
          <p aria-busy="true">{t('gym.loading')}</p>
        ) : live.length === 0 ? (
          <p className="store-muted">{t('gym.classes.nobody')}</p>
        ) : (
          <ul className="gym-plain">
            {live.map((b) => (
              <li key={b.id} className="gym-roster__row">
                <span>
                  <strong>{b.member.name}</strong> <small dir="ltr">{b.member.phone}</small>
                </span>
                {b.status === 'attended' ? (
                  <Badge tone="success">{t('gym.booking.attended')}</Badge>
                ) : null}
                <span className="gym-roster__acts">
                  {canMark ? (
                    <Button
                      size="sm"
                      variant={b.status === 'attended' ? 'ghost' : 'secondary'}
                      loading={busy === b.id}
                      onClick={() =>
                        void run(b.id, () =>
                          bookingStep(
                            locale,
                            b.id,
                            b.status === 'attended' ? 'unattend' : 'attend',
                          ),
                        )
                      }
                    >
                      {b.status === 'attended'
                        ? t('gym.booking.unattend')
                        : t('gym.booking.attend')}
                    </Button>
                  ) : null}
                  {canBook ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === b.id}
                      onClick={() => void run(b.id, () => bookingStep(locale, b.id, 'cancel'))}
                    >
                      {t('gym.booking.cancel')}
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canBook ? (
          <section className="gym-roster__add">
            <h3>{t('gym.booking.add')}</h3>
            <Input
              type="search"
              value={query}
              placeholder={t('gym.desk.search')}
              aria-label={t('gym.desk.search')}
              onChange={(e) => setQuery(e.target.value)}
            />
            <ul className="gym-plain">
              {found.map((m) => (
                <li key={m.id} className="gym-roster__row">
                  <span>
                    <strong>{m.name}</strong> <small dir="ltr">{m.phone}</small>
                  </span>
                  <Button
                    size="sm"
                    loading={busy === m.id}
                    onClick={() =>
                      void run(m.id, () =>
                        book(locale, {
                          class_id: session.class.id,
                          on_date: session.on_date,
                          customer_id: m.id,
                        }),
                      ).then(() => setQuery(''))
                    }
                  >
                    {t('gym.booking.book')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Modal>
  );
}
