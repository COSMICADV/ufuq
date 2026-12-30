'use client';

import Link from 'next/link';
import { createTranslator, formatDateTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { ApiError, issueKeys } from '../../../lib/api-client';
import {
  bookMine,
  byDay,
  cancelMine,
  dayLabel,
  joinGym,
  loadMyCode,
  loadMyGym,
  loadMyGyms,
  clearPending,
  readPending,
} from '../../../lib/gym';
import type { MyGym, MyGymRow, MySession } from '../../../lib/gym';
import { Badge, Button } from '../../design-system';
import { RotatingCode } from '../../gym/door-code';
import { MembershipLine } from '../../gym/gym-parts';
import { PersonalIcon } from '../personal-shell';

/**
 * Personal → Gym: each gym the person belongs to. Their door code, their
 * membership and visits left, their visits, and the week's classes, which
 * they book and cancel themselves.
 */
export function MyGymScreen({ locale }: { readonly locale: Locale }): React.JSX.Element {
  // One translator per language: `load` depends on it, so a new one on every
  // render would reload the gyms in a loop.
  const t = useMemo(() => createTranslator(locale), [locale]);
  const [gyms, setGyms] = useState<readonly MyGymRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setFailed(false);
    // An invite opened before signing in is taken up here.
    const pending = readPending();
    if (pending) {
      clearPending();
      try {
        const joined = await joinGym(locale, pending);
        setNotice({ ok: true, text: t('gym.join.done', { gym: joined.name }) });
        setChosen(joined.company_id);
      } catch (error) {
        setNotice({ ok: false, text: joinProblem(t, error) });
      }
    }
    try {
      const all = await loadMyGyms(locale);
      setGyms(all);
      setChosen((c) => c ?? all[0]?.company_id ?? null);
    } catch {
      setFailed(true);
    }
  }, [locale, t]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="pscreen gym-mine">
      <header className="pscreen-head">
        <PersonalIcon entry="gym" size={64} />
        <div>
          <h1>{t('personal.nav.gym')}</h1>
          <p>{t('personal.about.gym')}</p>
        </div>
      </header>
      {notice ? (
        <p className={notice.ok ? 'gym-ok' : 'store-failure'} role={notice.ok ? 'status' : 'alert'}>
          {notice.text}
        </p>
      ) : null}
      {failed ? (
        <div role="alert">
          <p>{t('gym.failed')}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {t('action.retry')}
          </Button>
        </div>
      ) : gyms === null ? (
        <p aria-busy="true" className="store-muted">
          {t('gym.loading')}
        </p>
      ) : gyms.length === 0 ? (
        <section className="pempty">
          <PersonalIcon entry="gym" size={96} />
          <h2>{t('gym.mine.none_title')}</h2>
          <p>{t('gym.mine.none_help')}</p>
        </section>
      ) : (
        <>
          {gyms.length > 1 ? (
            <nav className="fin-tabs" aria-label={t('personal.nav.gym')}>
              {gyms.map((g) => (
                <button
                  key={g.company_id}
                  type="button"
                  aria-current={chosen === g.company_id ? 'page' : undefined}
                  onClick={() => setChosen(g.company_id)}
                >
                  {g.name}
                </button>
              ))}
            </nav>
          ) : null}
          {chosen ? <OneGym key={chosen} t={t} locale={locale} id={chosen} /> : null}
        </>
      )}
    </div>
  );
}

function joinProblem(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    const key = issueKeys(error).token;
    if (key) return t(`gym.join.problem_${key}`);
  }
  return t('gym.failed');
}

function OneGym({
  t,
  locale,
  id,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly id: string;
}): React.JSX.Element {
  const [gym, setGym] = useState<MyGym | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    loadMyGym(locale, id).then(setGym, () => setFailed(true));
  }, [locale, id]);
  useEffect(load, [load]);
  const code = useCallback(() => loadMyCode(locale, id), [locale, id]);

  if (failed)
    return (
      <div role="alert">
        <p>{t('gym.failed')}</p>
        <Button variant="secondary" size="sm" onClick={load}>
          {t('action.retry')}
        </Button>
      </div>
    );
  if (!gym)
    return (
      <p aria-busy="true" className="store-muted">
        {t('gym.loading')}
      </p>
    );

  const act = async (s: MySession): Promise<void> => {
    const key = `${s.class.id}|${s.on_date}`;
    setBusy(key);
    setProblem(null);
    try {
      setGym(
        s.mine
          ? await cancelMine(locale, id, s.mine.id)
          : await bookMine(locale, id, { class_id: s.class.id, on_date: s.on_date }),
      );
    } catch (error) {
      const issue = error instanceof ApiError ? issueKeys(error).booking : undefined;
      setProblem(issue ? t(`gym.mine.problem_${issue}`) : t('gym.failed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="gym-mine__body">
      <section className="gym-mine__card" aria-label={t('gym.mine.code')}>
        <h2>{gym.name}</h2>
        <RotatingCode t={t} load={code} />
        <p className="store-muted">{t('gym.mine.code_help')}</p>
      </section>
      <section className="gym-mine__card">
        <h2>{t('gym.mine.membership')}</h2>
        {gym.current ? (
          <MembershipLine t={t} locale={locale} membership={gym.current} />
        ) : (
          <>
            <Badge tone="warning">{t('gym.desk.no_membership')}</Badge>
            <p className="store-muted">{t('gym.mine.renew_at_desk')}</p>
          </>
        )}
      </section>
      <section className="gym-mine__card gym-mine__wide">
        <h2>{t('gym.mine.classes')}</h2>
        {problem ? (
          <p className="store-failure" role="alert">
            {problem}
          </p>
        ) : null}
        {gym.sessions.length === 0 ? (
          <p className="store-muted">{t('gym.mine.no_classes')}</p>
        ) : (
          byDay(gym.sessions).map((day) => (
            <div key={day.date} className="gym-mine__day">
              <h3>{dayLabel(day.date, locale)}</h3>
              <ul className="gym-plain">
                {(day.sessions as MySession[]).map((s) => {
                  const full = s.booked >= s.class.capacity && !s.mine;
                  const past = s.on_date < gym.today;
                  return (
                    <li key={`${s.class.id}|${s.on_date}`}>
                      <span>
                        <strong dir="ltr">{s.class.starts_at}</strong> {s.class.name}
                        {s.class.coach ? ` · ${s.class.coach.name}` : ''}
                        <small className="store-muted">
                          {' '}
                          {t('gym.mine.places', {
                            booked: String(s.booked),
                            capacity: String(s.class.capacity),
                          })}
                        </small>
                      </span>
                      {s.mine?.status === 'attended' ? (
                        <Badge tone="success">{t('gym.booking.attended')}</Badge>
                      ) : past ? null : (
                        <Button
                          size="sm"
                          variant={s.mine ? 'secondary' : 'primary'}
                          disabled={full || (!s.mine && !gym.current)}
                          loading={busy === `${s.class.id}|${s.on_date}`}
                          onClick={() => void act(s)}
                        >
                          {s.mine
                            ? t('gym.mine.cancel')
                            : full
                              ? t('gym.mine.full')
                              : t('gym.mine.book')}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </section>
      <section className="gym-mine__card">
        <h2>{t('gym.member.visits')}</h2>
        {gym.member.checkins.length === 0 ? (
          <p className="store-muted">{t('gym.mine.no_visits')}</p>
        ) : (
          <ul className="gym-plain">
            {gym.member.checkins.slice(0, 10).map((c) => (
              <li key={c.at}>
                {formatDateTime(new Date(c.at), { locale, timeZone: gym.time_zone })} ·{' '}
                {c.plan_name}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="store-muted">
        <Link href={`/${locale}/personal`}>{t('gym.mine.back')}</Link>
      </p>
    </div>
  );
}
