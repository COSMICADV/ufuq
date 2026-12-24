'use client';

import { createTranslator, formatDateTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  addMember,
  cancelMembership,
  checkIn,
  findMembers,
  inviteLink,
  inviteMember,
  loadCheckinsToday,
  loadDashboard,
  loadMember,
  loadPlans,
  sellMembership,
  whatsappLink,
} from '../../lib/gym';
import type { Checkin, GymDashboard, GymMe, Member, MemberRow, Plan } from '../../lib/gym';
import { fromMinor, newClientKey, toMinor } from '../../lib/restaurant';
import { Badge, Button, EmptyState, Field, Input, KpiCard, Modal } from '../design-system';

import { dateText, GymGate, gymMoney, MembershipLine } from './gym-parts';
import type { Surface } from './gym-parts';

function timeText(iso: string, me: GymMe, locale: Locale): string {
  return formatDateTime(new Date(iso), { locale, timeZone: me.time_zone });
}

/** `/…/gym-desk` — the front desk: find a member, check them in, sell a membership. */
export function GymDesk({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <GymGate
      locale={locale}
      title={t('gym.desk.title')}
      description={t('gym.desk.help')}
      need="checkin"
    >
      {(me) => <Desk t={t} me={me} locale={locale} />}
    </GymGate>
  );
}

function Desk({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly MemberRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [today, setToday] = useState<readonly Checkin[]>([]);
  const [day, setDay] = useState<GymDashboard | null>(null);
  const canCheckIn = me.actions.includes('checkin');

  const refreshToday = useCallback(() => {
    if (canCheckIn) loadCheckinsToday(locale).then(setToday, () => setToday([]));
    if (me.owner) loadDashboard(locale).then(setDay, () => setDay(null));
  }, [locale, canCheckIn, me.owner]);
  useEffect(refreshToday, [refreshToday]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setFailed(false);
      findMembers(locale, query, controller.signal).then(setRows, (error: unknown) => {
        if (!controller.signal.aborted) {
          setFailed(true);
          void error;
        }
      });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [locale, query]);

  return (
    <>
      {day ? (
        <div className="gym-kpis">
          <KpiCard
            label={t('gym.day.checkins')}
            value={String(day.checkins_today)}
            delta={t('gym.day.today')}
          />
          <KpiCard
            label={t('gym.day.active')}
            value={String(day.active_members)}
            delta={t('gym.day.members')}
          />
          <KpiCard
            label={t('gym.day.sales')}
            value={gymMoney(
              fromMinor(toMinor(day.sales_today.cash) + toMinor(day.sales_today.card)),
              me,
              locale,
            )}
            delta={t('gym.day.sales_split', {
              count: String(day.sales_today.count),
              cash: gymMoney(day.sales_today.cash, me, locale),
              card: gymMoney(day.sales_today.card, me, locale),
            })}
          />
        </div>
      ) : null}
      <div className="gym-desk">
        <section className="store-card gym-desk__find" aria-label={t('gym.desk.find')}>
          <div className="gym-desk__search">
            <Input
              type="search"
              value={query}
              autoFocus
              placeholder={t('gym.desk.search')}
              aria-label={t('gym.desk.search')}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button variant="secondary" onClick={() => setAdding(true)}>
              {t('gym.desk.new_member')}
            </Button>
          </div>
          {failed ? (
            <p className="store-failure" role="alert">
              {t('gym.desk.search_failed')}
            </p>
          ) : rows === null ? (
            <p aria-busy="true" className="store-muted">
              {t('gym.loading')}
            </p>
          ) : rows.length === 0 ? (
            <p className="store-muted">
              {query.trim() ? t('gym.desk.no_match') : t('gym.desk.no_members')}
            </p>
          ) : (
            <ul className="gym-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className={chosen === r.id ? 'is-on' : ''}
                    aria-pressed={chosen === r.id}
                    onClick={() => setChosen(r.id)}
                  >
                    <span className="gym-list__who">
                      <strong>{r.name}</strong>
                      <small dir="ltr">{r.phone}</small>
                      {r.has_account ? (
                        <small className="gym-app">{t('gym.invite.has_app')}</small>
                      ) : null}
                    </span>
                    {r.current ? (
                      <MembershipLine t={t} locale={locale} membership={r.current} />
                    ) : (
                      <Badge tone="warning">{t('gym.desk.no_membership')}</Badge>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="store-card gym-desk__member" aria-label={t('gym.desk.member')}>
          {chosen ? (
            <MemberPanel
              key={chosen}
              t={t}
              me={me}
              locale={locale}
              id={chosen}
              onChanged={() => {
                refreshToday();
                findMembers(locale, query).then(setRows, () => undefined);
              }}
            />
          ) : (
            <EmptyState
              title={t('gym.desk.pick_title')}
              description={t('gym.desk.pick_help')}
              action={null}
            />
          )}
        </section>
      </div>
      {canCheckIn ? (
        <section className="store-card" aria-label={t('gym.desk.in_today')}>
          <h2>
            {t('gym.desk.in_today')} <span className="gym-count">{today.length}</span>
          </h2>
          {today.length === 0 ? (
            <p className="store-muted">{t('gym.desk.nobody_yet')}</p>
          ) : (
            <ul className="gym-today">
              {today.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => setChosen(c.member.id)}>
                    <strong>{c.member.name}</strong>
                    <span>{c.membership.plan_name}</span>
                    <small>{timeText(c.at, me, locale)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {me.owner && day && day.expiring.length ? (
        <section className="store-card" aria-label={t('gym.day.expiring')}>
          <h2>{t('gym.day.expiring')}</h2>
          <ul className="gym-today">
            {day.expiring.map((e) => (
              <li key={`${e.member.id}-${e.ends_on}`}>
                <button type="button" onClick={() => setChosen(e.member.id)}>
                  <strong>{e.member.name}</strong>
                  <span>{e.plan_name}</span>
                  <small>{t('gym.membership.until', { date: dateText(e.ends_on, locale) })}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {adding ? (
        <NewMember
          t={t}
          locale={locale}
          onClose={() => setAdding(false)}
          onAdded={(m) => {
            setAdding(false);
            setChosen(m.id);
            setQuery(m.phone);
          }}
        />
      ) : null}
    </>
  );
}

function checkinProblem(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    const issue = issueKeys(error).membership?.[0];
    if (issue) return t(`gym.checkin.problem.${issue}`);
    if (error.status === 403) return t('gym.not_allowed');
  }
  return t('gym.failed');
}

function MemberPanel({
  t,
  me,
  locale,
  id,
  onChanged,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
  readonly id: string;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const [member, setMember] = useState<Member | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [selling, setSelling] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    loadMember(locale, id).then(setMember, () => setFailed(true));
  }, [locale, id]);
  useEffect(load, [load]);

  if (failed)
    return (
      <div role="alert">
        <p>{t('gym.failed')}</p>
        <Button variant="secondary" size="sm" onClick={load}>
          {t('action.retry')}
        </Button>
      </div>
    );
  if (!member)
    return (
      <p aria-busy="true" className="store-muted">
        {t('gym.loading')}
      </p>
    );

  const doCheckIn = async (): Promise<void> => {
    setBusy(true);
    setResult(null);
    try {
      const done = await checkIn(locale, member.id);
      setResult({
        ok: true,
        text: done.again
          ? t('gym.checkin.again', { name: member.name })
          : done.membership.visits_left !== null
            ? t('gym.checkin.ok_visits', {
                name: member.name,
                count: String(done.membership.visits_left),
              })
            : t('gym.checkin.ok', { name: member.name }),
      });
      load();
      onChanged();
    } catch (error) {
      setResult({ ok: false, text: checkinProblem(t, error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gym-member">
      <header className="gym-member__head">
        <div>
          <h2>{member.name}</h2>
          <p dir="ltr" className="store-muted">
            {member.phone}
          </p>
        </div>
        {member.current ? (
          <MembershipLine t={t} locale={locale} membership={member.current} />
        ) : (
          <Badge tone="warning">{t('gym.desk.no_membership')}</Badge>
        )}
      </header>
      <div className="gym-member__actions">
        {me.actions.includes('checkin') ? (
          <Button size="lg" loading={busy} onClick={() => void doCheckIn()}>
            {t('gym.checkin.button')}
          </Button>
        ) : null}
        {me.actions.includes('sell') ? (
          <Button size="lg" variant="secondary" onClick={() => setSelling(true)}>
            {t('gym.sell.button')}
          </Button>
        ) : null}
        {me.actions.includes('sell') && !member.has_account ? (
          <Button size="lg" variant="ghost" onClick={() => setInviting(true)}>
            {t('gym.invite.button')}
          </Button>
        ) : null}
        {member.has_account ? <Badge tone="success">{t('gym.invite.has_app')}</Badge> : null}
      </div>
      {result ? (
        <p className={result.ok ? 'gym-ok' : 'store-failure'} role={result.ok ? 'status' : 'alert'}>
          {result.text}
        </p>
      ) : null}
      {member.bookings.length ? (
        <section>
          <h3>{t('gym.member.bookings')}</h3>
          <ul className="gym-plain">
            {member.bookings.map((b) => (
              <li key={b.id}>
                {b.class_name} · {dateText(b.on_date, locale)} {b.starts_at}
                {b.status === 'attended' ? (
                  <Badge tone="success">{t('gym.booking.attended')}</Badge>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3>{t('gym.member.memberships')}</h3>
        {member.memberships.length === 0 ? (
          <p className="store-muted">{t('gym.member.no_memberships')}</p>
        ) : (
          <ul className="gym-plain">
            {member.memberships.map((m) => (
              <li key={m.id}>
                <MembershipLine t={t} locale={locale} membership={m} />
                <small className="store-muted">
                  {dateText(m.starts_on, locale)} – {dateText(m.ends_on, locale)} ·{' '}
                  {gymMoney(m.price, me, locale)} · {t(`gym.sell.paid_${m.paid_by}`)}
                  {m.cancel_reason ? ` · ${m.cancel_reason}` : ''}
                </small>
                {me.owner && m.standing !== 'cancelled' ? (
                  <Button variant="ghost" size="sm" onClick={() => setCancelling(m.id)}>
                    {t('gym.member.cancel')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {member.checkins.length ? (
        <section>
          <h3>{t('gym.member.visits')}</h3>
          <ul className="gym-plain">
            {member.checkins.slice(0, 8).map((c) => (
              <li key={c.at}>
                {timeText(c.at, me, locale)} · {c.plan_name}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {inviting ? (
        <InviteDialog t={t} locale={locale} member={member} onClose={() => setInviting(false)} />
      ) : null}
      {selling ? (
        <SellDialog
          t={t}
          me={me}
          locale={locale}
          member={member}
          onClose={() => setSelling(false)}
          onSold={(m) => {
            setSelling(false);
            setMember(m);
            setResult({ ok: true, text: t('gym.sell.done', { name: m.name }) });
            onChanged();
          }}
        />
      ) : null}
      {cancelling ? (
        <CancelDialog
          t={t}
          locale={locale}
          id={cancelling}
          onClose={() => setCancelling(null)}
          onDone={(m) => {
            setCancelling(null);
            setMember(m);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The member's link to their own account: sent by WhatsApp or email from the
 * desk's own phone or computer, or copied. Each opening of the dialog makes a
 * new link; an old unused one still works until it expires.
 */
function InviteDialog({
  t,
  locale,
  member,
  onClose,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly member: Member;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [link, setLink] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    inviteMember(locale, member.id).then(
      (invite) => setLink(inviteLink(window.location.origin, locale, invite)),
      () => setFailed(true),
    );
  }, [locale, member.id]);
  const message = link ? t('gym.invite.message', { name: member.name, link }) : '';
  return (
    <Modal
      open
      title={t('gym.invite.title', { name: member.name })}
      closeLabel={t('action.close')}
      onClose={onClose}
    >
      {failed ? (
        <p className="store-failure" role="alert">
          {t('gym.failed')}
        </p>
      ) : !link ? (
        <p aria-busy="true" className="store-muted">
          {t('gym.loading')}
        </p>
      ) : (
        <div className="gym-invite">
          <p>{t('gym.invite.help')}</p>
          <input
            className="gym-invite__link"
            dir="ltr"
            readOnly
            value={link}
            onFocus={(e) => e.target.select()}
          />
          <div className="gym-member__actions">
            <a
              className="gym-invite__send"
              href={whatsappLink(member.phone, message)}
              target="_blank"
              rel="noreferrer"
            >
              {t('gym.invite.whatsapp')}
            </a>
            <a
              className="gym-invite__send"
              href={`mailto:?subject=${encodeURIComponent(t('gym.invite.subject'))}&body=${encodeURIComponent(message)}`}
            >
              {t('gym.invite.email')}
            </a>
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => setCopied(true));
              }}
            >
              {copied ? t('gym.invite.copied') : t('gym.invite.copy')}
            </Button>
          </div>
          <p className="store-muted">{t('gym.invite.expires')}</p>
        </div>
      )}
    </Modal>
  );
}

function SellDialog({
  t,
  me,
  locale,
  member,
  onClose,
  onSold,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
  readonly member: Member;
  readonly onClose: () => void;
  readonly onSold: (member: Member) => void;
}): React.JSX.Element {
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [planId, setPlanId] = useState('');
  const [startsOn, setStartsOn] = useState(me.today);
  const [paidBy, setPaidBy] = useState<'cash' | 'card'>('cash');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newClientKey());
  useEffect(() => {
    loadPlans(locale).then(
      (all) => {
        const active = all.filter((p) => p.active);
        setPlans(active);
        setPlanId(active[0]?.id ?? '');
      },
      () => setPlans([]),
    );
  }, [locale]);
  const plan = plans?.find((p) => p.id === planId);
  const sell = async (): Promise<void> => {
    if (!plan) return;
    setBusy(true);
    setProblem(null);
    try {
      onSold(
        await sellMembership(locale, {
          client_key: key.current,
          customer_id: member.id,
          plan_id: plan.id,
          starts_on: startsOn,
          paid_by: paidBy,
        }),
      );
    } catch (error) {
      const fields = error instanceof ApiError ? issueKeys(error) : {};
      setProblem(fields.starts_on ? t('gym.sell.bad_start') : t('gym.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('gym.sell.title', { name: member.name })}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button loading={busy} disabled={!plan} onClick={() => void sell()}>
          {plan
            ? t('gym.sell.confirm', { price: gymMoney(plan.price, me, locale) })
            : t('gym.sell.button')}
        </Button>
      }
    >
      {plans === null ? (
        <p aria-busy="true">{t('gym.loading')}</p>
      ) : plans.length === 0 ? (
        <p className="store-muted">{t('gym.sell.no_plans')}</p>
      ) : (
        <div className="gym-form">
          <fieldset className="gym-plans">
            <legend>{t('gym.sell.plan')}</legend>
            {plans.map((p) => (
              <label key={p.id} className={planId === p.id ? 'is-on' : ''}>
                <input
                  type="radio"
                  name="plan"
                  checked={planId === p.id}
                  onChange={() => setPlanId(p.id)}
                />
                <span>
                  <strong>{p.name}</strong>
                  <small>
                    {p.kind === 'visits'
                      ? t('gym.plan.visits_in_days', {
                          visits: String(p.visits ?? 0),
                          days: String(p.days),
                        })
                      : t('gym.plan.days', { days: String(p.days) })}
                  </small>
                </span>
                <strong>{gymMoney(p.price, me, locale)}</strong>
              </label>
            ))}
          </fieldset>
          <Field label={t('gym.sell.starts_on')}>
            <Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
          </Field>
          <fieldset className="gym-plans gym-plans--row">
            <legend>{t('gym.sell.paid_by')}</legend>
            {(['cash', 'card'] as const).map((k) => (
              <label key={k} className={paidBy === k ? 'is-on' : ''}>
                <input
                  type="radio"
                  name="paid"
                  checked={paidBy === k}
                  onChange={() => setPaidBy(k)}
                />
                <span>{t(`gym.sell.paid_${k}`)}</span>
              </label>
            ))}
          </fieldset>
          {problem ? (
            <p className="store-failure" role="alert">
              {problem}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}

function NewMember({
  t,
  locale,
  onClose,
  onAdded,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly onClose: () => void;
  readonly onAdded: (member: Member) => void;
}): React.JSX.Element {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (name.trim().length < 2) problems.name = t('validation.required');
    if (phone.trim().length < 5) problems.phone = t('validation.required');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      onAdded(await addMember(locale, { name: name.trim(), phone: phone.trim() }));
    } catch (error) {
      const fields = error instanceof ApiError ? issueKeys(error) : {};
      setErrors(fields.phone ? { phone: t('gym.member.bad_phone') } : { name: t('gym.failed') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('gym.desk.new_member')}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button loading={busy} onClick={() => void save()}>
          {t('gym.member.add')}
        </Button>
      }
    >
      <div className="gym-form">
        <Field
          label={t('gym.member.name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label={t('gym.member.phone')}
          required
          {...(errors.phone ? { error: errors.phone } : {})}
        >
          <Input
            value={phone}
            maxLength={30}
            dir="ltr"
            inputMode="tel"
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <p className="store-muted">{t('gym.member.same_phone')}</p>
      </div>
    </Modal>
  );
}

function CancelDialog({
  t,
  locale,
  id,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly id: string;
  readonly onClose: () => void;
  readonly onDone: (member: Member) => void;
}): React.JSX.Element {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    if (reason.trim().length < 3) {
      setError(t('gym.member.reason_needed'));
      return;
    }
    setBusy(true);
    try {
      onDone(await cancelMembership(locale, id, reason.trim()));
    } catch {
      setError(t('gym.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('gym.member.cancel_title')}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button variant="destructive" loading={busy} onClick={() => void save()}>
          {t('gym.member.cancel')}
        </Button>
      }
    >
      <Field label={t('gym.member.reason')} required {...(error ? { error } : {})}>
        <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}
