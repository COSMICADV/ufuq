'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  loadClasses,
  loadGymStaff,
  loadPlans,
  saveClass,
  savePlan,
  setGymStaff,
  weekdayName,
} from '../../lib/gym';
import type { GymClass, GymMe, GymRole, GymStaffRow, Plan } from '../../lib/gym';
import { isMoney } from '../../lib/restaurant';
import { Badge, Button, Field, Input, Modal, Select, Toggle } from '../design-system';

import { GymGate, gymMoney } from './gym-parts';
import type { Surface } from './gym-parts';

type Tab = 'plans' | 'classes' | 'team';

/** `/admin/gym` — the owner sets the gym up: plans and prices, the weekly classes, the team. */
export function GymSetup({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [tab, setTab] = useState<Tab>('plans');
  return (
    <GymGate
      locale={locale}
      title={t('gym.setup.title')}
      description={t('gym.setup.help')}
      need="setup"
    >
      {(me) => (
        <>
          <div className="store-tabs" role="tablist" aria-label={t('gym.setup.title')}>
            {(['plans', 'classes', 'team'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
              >
                {t(`gym.setup.tab_${key}`)}
              </button>
            ))}
          </div>
          {tab === 'plans' ? <Plans t={t} me={me} locale={locale} /> : null}
          {tab === 'classes' ? <Classes t={t} locale={locale} /> : null}
          {tab === 'team' ? <Team t={t} locale={locale} /> : null}
        </>
      )}
    </GymGate>
  );
}

function useList<T>(load: (signal: AbortSignal) => Promise<T[]>): {
  rows: readonly T[] | null;
  failed: boolean;
  set: (rows: T[]) => void;
  reload: () => void;
} {
  const [rows, setRows] = useState<readonly T[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(() => {
    const controller = new AbortController();
    setFailed(false);
    load(controller.signal).then(setRows, () => setFailed(true));
  }, [load]);
  useEffect(reload, [reload]);
  return { rows, failed, set: setRows, reload };
}

function Failed({ t, onRetry }: { readonly t: Translator; readonly onRetry: () => void }) {
  return (
    <div role="alert" className="store-card">
      <p>{t('gym.failed')}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {t('action.retry')}
      </Button>
    </div>
  );
}

// --- Plans -----------------------------------------------------------------------------

function Plans({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: GymMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadPlans(locale, signal), [locale]);
  const list = useList(load);
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  if (list.failed) return <Failed t={t} onRetry={list.reload} />;
  return (
    <section className="store-card">
      <div className="gym-head">
        <p className="store-muted">{t('gym.setup.plans_help')}</p>
        <Button onClick={() => setEditing('new')}>{t('gym.setup.add_plan')}</Button>
      </div>
      {list.rows === null ? (
        <p aria-busy="true">{t('gym.loading')}</p>
      ) : list.rows.length === 0 ? (
        <p className="store-muted">{t('gym.setup.no_plans')}</p>
      ) : (
        <ul className="gym-plain gym-rows">
          {list.rows.map((p) => (
            <li key={p.id} className={p.active ? '' : 'is-off'}>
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
              <strong className="store-num">{gymMoney(p.price, me, locale)}</strong>
              {p.active ? null : <Badge tone="cancelled">{t('gym.setup.off')}</Badge>}
              <Button variant="secondary" size="sm" onClick={() => setEditing(p)}>
                {t('gym.setup.edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <PlanDialog
          t={t}
          locale={locale}
          plan={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(rows) => {
            list.set(rows);
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function PlanDialog({
  t,
  locale,
  plan,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly plan: Plan | null;
  readonly onClose: () => void;
  readonly onSaved: (rows: Plan[]) => void;
}): React.JSX.Element {
  const [form, setForm] = useState({
    name: plan?.name ?? '',
    kind: plan?.kind ?? ('period' as 'period' | 'visits'),
    days: String(plan?.days ?? 30),
    visits: String(plan?.visits ?? 12),
    price: plan?.price ?? '',
    active: plan?.active ?? true,
  });
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const whole = (v: string, max: number): boolean =>
    /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= max;
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!form.name.trim()) problems.name = t('validation.required');
    if (!whole(form.days, 1100)) problems.days = t('gym.setup.bad_number');
    if (form.kind === 'visits' && !whole(form.visits, 1000))
      problems.visits = t('gym.setup.bad_number');
    if (!isMoney(form.price)) problems.price = t('gym.setup.bad_price');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      onSaved(
        await savePlan(locale, plan?.id ?? null, {
          name: form.name.trim(),
          kind: form.kind,
          days: Number(form.days),
          visits: form.kind === 'visits' ? Number(form.visits) : null,
          price: form.price.trim(),
          active: form.active,
        }),
      );
    } catch {
      setErrors({ name: t('gym.failed') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={plan ? t('gym.setup.edit_plan') : t('gym.setup.add_plan')}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button loading={busy} onClick={() => void save()}>
          {t('gym.setup.save')}
        </Button>
      }
    >
      <div className="gym-form">
        <Field
          label={t('gym.setup.plan_name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input
            value={form.name}
            maxLength={80}
            placeholder={t('gym.setup.plan_name_hint')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <fieldset className="gym-plans gym-plans--row">
          <legend>{t('gym.setup.kind')}</legend>
          {(['period', 'visits'] as const).map((k) => (
            <label key={k} className={form.kind === k ? 'is-on' : ''}>
              <input
                type="radio"
                name="kind"
                checked={form.kind === k}
                onChange={() => setForm({ ...form, kind: k })}
              />
              <span>{t(`gym.setup.kind_${k}`)}</span>
            </label>
          ))}
        </fieldset>
        <div className="gym-form__row">
          <Field
            label={form.kind === 'visits' ? t('gym.setup.valid_days') : t('gym.setup.days')}
            {...(errors.days ? { error: errors.days } : {})}
          >
            <Input
              value={form.days}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setForm({ ...form, days: e.target.value })}
            />
          </Field>
          {form.kind === 'visits' ? (
            <Field
              label={t('gym.setup.visits')}
              {...(errors.visits ? { error: errors.visits } : {})}
            >
              <Input
                value={form.visits}
                inputMode="numeric"
                dir="ltr"
                onChange={(e) => setForm({ ...form, visits: e.target.value })}
              />
            </Field>
          ) : null}
          <Field label={t('gym.setup.price')} {...(errors.price ? { error: errors.price } : {})}>
            <Input
              value={form.price}
              inputMode="decimal"
              dir="ltr"
              onChange={(e) => setForm({ ...form, price: e.target.value })}
            />
          </Field>
        </div>
        <Toggle
          label={t('gym.setup.on_sale')}
          checked={form.active}
          onChange={(e) => setForm({ ...form, active: e.target.checked })}
        />
      </div>
    </Modal>
  );
}

// --- Classes ---------------------------------------------------------------------------

function Classes({ t, locale }: { readonly t: Translator; readonly locale: Locale }) {
  const load = useCallback((signal: AbortSignal) => loadClasses(locale, signal), [locale]);
  const list = useList(load);
  const team = useList(
    useCallback((signal: AbortSignal) => loadGymStaff(locale, signal), [locale]),
  );
  const [editing, setEditing] = useState<GymClass | 'new' | null>(null);
  if (list.failed) return <Failed t={t} onRetry={list.reload} />;
  return (
    <section className="store-card">
      <div className="gym-head">
        <p className="store-muted">{t('gym.setup.classes_help')}</p>
        <Button onClick={() => setEditing('new')}>{t('gym.setup.add_class')}</Button>
      </div>
      {list.rows === null ? (
        <p aria-busy="true">{t('gym.loading')}</p>
      ) : list.rows.length === 0 ? (
        <p className="store-muted">{t('gym.setup.no_classes')}</p>
      ) : (
        <ul className="gym-plain gym-rows">
          {list.rows.map((c) => (
            <li key={c.id} className={c.active ? '' : 'is-off'}>
              <span>
                <strong>{c.name}</strong>
                <small>
                  {weekdayName(c.weekday, locale)} · <span dir="ltr">{c.starts_at}</span> ·{' '}
                  {t('gym.setup.minutes', { count: String(c.minutes) })}
                  {c.coach ? ` · ${c.coach.name}` : ''}
                </small>
              </span>
              <span>{t('gym.setup.capacity_n', { count: String(c.capacity) })}</span>
              {c.active ? null : <Badge tone="cancelled">{t('gym.setup.off')}</Badge>}
              <Button variant="secondary" size="sm" onClick={() => setEditing(c)}>
                {t('gym.setup.edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ClassDialog
          t={t}
          locale={locale}
          cls={editing === 'new' ? null : editing}
          coaches={(team.rows ?? []).filter((s) => s.role === 'coach')}
          onClose={() => setEditing(null)}
          onSaved={(rows) => {
            list.set(rows);
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function ClassDialog({
  t,
  locale,
  cls,
  coaches,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly cls: GymClass | null;
  readonly coaches: readonly GymStaffRow[];
  readonly onClose: () => void;
  readonly onSaved: (rows: GymClass[]) => void;
}): React.JSX.Element {
  const [form, setForm] = useState({
    name: cls?.name ?? '',
    coach_id: cls?.coach?.id ?? '',
    weekday: String(cls?.weekday ?? 0),
    starts_at: cls?.starts_at ?? '18:00',
    minutes: String(cls?.minutes ?? 60),
    capacity: String(cls?.capacity ?? 15),
    active: cls?.active ?? true,
  });
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!form.name.trim()) problems.name = t('validation.required');
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(form.starts_at))
      problems.starts_at = t('gym.setup.bad_time');
    const minutes = Number(form.minutes);
    if (!/^\d+$/.test(form.minutes) || minutes < 10 || minutes > 300)
      problems.minutes = t('gym.setup.bad_number');
    const capacity = Number(form.capacity);
    if (!/^\d+$/.test(form.capacity) || capacity < 1 || capacity > 500)
      problems.capacity = t('gym.setup.bad_number');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      onSaved(
        await saveClass(locale, cls?.id ?? null, {
          name: form.name.trim(),
          coach_id: form.coach_id || null,
          weekday: Number(form.weekday),
          starts_at: form.starts_at,
          minutes,
          capacity,
          active: form.active,
        }),
      );
    } catch (error) {
      const fields = error instanceof ApiError ? issueKeys(error) : {};
      setErrors(fields.coach_id ? { coach_id: t('gym.failed') } : { name: t('gym.failed') });
    } finally {
      setBusy(false);
    }
  };
  // Keep a coach who is no longer on the team selectable on an existing class.
  const options = [
    ...coaches.map((c) => ({ id: c.employee_id, name: c.name })),
    ...(cls?.coach && !coaches.some((c) => c.employee_id === cls.coach?.id) ? [cls.coach] : []),
  ];
  return (
    <Modal
      open
      title={cls ? t('gym.setup.edit_class') : t('gym.setup.add_class')}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button loading={busy} onClick={() => void save()}>
          {t('gym.setup.save')}
        </Button>
      }
    >
      <div className="gym-form">
        <Field
          label={t('gym.setup.class_name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input
            value={form.name}
            maxLength={80}
            placeholder={t('gym.setup.class_name_hint')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <div className="gym-form__row">
          <Field label={t('gym.setup.weekday')}>
            <Select
              value={form.weekday}
              onChange={(e) => setForm({ ...form, weekday: e.target.value })}
            >
              {[6, 0, 1, 2, 3, 4, 5].map((d) => (
                <option key={d} value={String(d)}>
                  {weekdayName(d, locale)}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('gym.setup.starts_at')}
            {...(errors.starts_at ? { error: errors.starts_at } : {})}
          >
            <Input
              type="time"
              value={form.starts_at}
              onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
            />
          </Field>
        </div>
        <div className="gym-form__row">
          <Field
            label={t('gym.setup.minutes_label')}
            {...(errors.minutes ? { error: errors.minutes } : {})}
          >
            <Input
              value={form.minutes}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setForm({ ...form, minutes: e.target.value })}
            />
          </Field>
          <Field
            label={t('gym.setup.capacity')}
            {...(errors.capacity ? { error: errors.capacity } : {})}
          >
            <Input
              value={form.capacity}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setForm({ ...form, capacity: e.target.value })}
            />
          </Field>
        </div>
        <Field
          label={t('gym.setup.coach')}
          {...(options.length ? {} : { helper: t('gym.setup.no_coaches') })}
          {...(errors.coach_id ? { error: errors.coach_id } : {})}
        >
          <Select
            value={form.coach_id}
            onChange={(e) => setForm({ ...form, coach_id: e.target.value })}
          >
            <option value="">{t('gym.setup.no_coach')}</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Toggle
          label={t('gym.setup.on_timetable')}
          checked={form.active}
          onChange={(e) => setForm({ ...form, active: e.target.checked })}
        />
      </div>
    </Modal>
  );
}

// --- Team ------------------------------------------------------------------------------

function Team({ t, locale }: { readonly t: Translator; readonly locale: Locale }) {
  const load = useCallback((signal: AbortSignal) => loadGymStaff(locale, signal), [locale]);
  const list = useList(load);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (list.failed) return <Failed t={t} onRetry={list.reload} />;
  const change = async (row: GymStaffRow, role: GymRole | null): Promise<void> => {
    setBusy(row.employee_id);
    setProblem(null);
    try {
      list.set(await setGymStaff(locale, row.employee_id, role));
    } catch {
      setProblem(t('gym.failed'));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="store-card">
      <p className="store-muted">{t('gym.setup.team_help')}</p>
      {problem ? (
        <p className="store-failure" role="alert">
          {problem}
        </p>
      ) : null}
      {list.rows === null ? (
        <p aria-busy="true">{t('gym.loading')}</p>
      ) : list.rows.length === 0 ? (
        <p className="store-muted">{t('gym.setup.no_employees')}</p>
      ) : (
        <ul className="gym-plain gym-rows">
          {list.rows.map((row) => (
            <li key={row.employee_id}>
              <strong>{row.name}</strong>
              <Select
                aria-label={t('gym.setup.role_for', { name: row.name })}
                value={row.role ?? ''}
                disabled={busy === row.employee_id}
                onChange={(e) => void change(row, (e.target.value || null) as GymRole | null)}
              >
                <option value="">{t('gym.setup.role_none')}</option>
                <option value="reception">{t('gym.role.reception')}</option>
                <option value="coach">{t('gym.role.coach')}</option>
              </Select>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
