'use client';

/**
 * The platform owner's billing tab: the plans (names, prices, limits, what
 * they include) and every active Business company's subscription, with the
 * two hand controls — change a company's plan or trial, and record a payment
 * received outside Paymob. Every call carries the owner key header.
 */

import { createTranslator, formatDate, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { apiUrl } from '../../lib/api-client';
import { planName } from '../../lib/billing';
import type { Plan, SubscriptionState } from '../../lib/billing';
import {
  Alert,
  Badge,
  Button,
  Choice,
  Field,
  Input,
  Modal,
  Select,
  Skeleton,
  Textarea,
} from '../design-system';

interface CompanyRow {
  readonly company_id: string;
  readonly company_name: string;
  readonly admin_email: string | null;
  readonly active_users: number;
  readonly billed: boolean;
  readonly plan_id: string | null;
  readonly plan_name_ar: string | null;
  readonly plan_name_en: string | null;
  readonly period: 'monthly' | 'yearly' | null;
  readonly paid_until: string | null;
  readonly grace_days: number | null;
  readonly state: SubscriptionState | null;
  readonly due_at: string | null;
  readonly last_paid_at: string | null;
  readonly charge_monthly: string | null;
}

const STATE_TONE = {
  free: 'info',
  trialing: 'info',
  active: 'success',
  past_due: 'warning',
  locked: 'danger',
} as const;

type Dialog =
  | { kind: 'plan'; plan: Plan | null }
  | { kind: 'assign'; row: CompanyRow }
  | { kind: 'payment'; row: CompanyRow };

export function OwnerBilling({
  locale,
  ownerKey,
}: {
  readonly locale: Locale;
  readonly ownerKey: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [rows, setRows] = useState<readonly CompanyRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const call = useCallback(
    async <T,>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> => {
      const res = await fetch(apiUrl(`/owner/billing${path}`), {
        method,
        headers: {
          'x-owner-key': ownerKey,
          'accept-language': locale,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        cache: 'no-store',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.json()) as { data: T }).data;
    },
    [ownerKey, locale],
  );

  const load = useCallback(async (): Promise<void> => {
    setFailed(false);
    try {
      const [p, s] = await Promise.all([
        call<Plan[]>('/plans'),
        call<CompanyRow[]>('/subscriptions'),
      ]);
      setPlans(p);
      setRows(s);
    } catch {
      setFailed(true);
    }
  }, [call]);

  useEffect(() => {
    void load();
  }, [load]);

  const date = (iso: string | null): string =>
    iso ? formatDate(new Date(iso), { locale, timeZone: 'Africa/Cairo' }) : '—';
  const money = (amount: string | null): string =>
    amount ? formatMoney(amount, 'EGP', { locale }) : '—';
  const saved = (): void => {
    setDialog(null);
    setNotice(t('owner_billing.saved'));
    void load();
  };

  if (failed) {
    return (
      <Alert tone="danger" title={t('owner.load_error')}>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {t('action.retry')}
        </Button>
      </Alert>
    );
  }
  if (!plans || !rows) return <Skeleton lines={6} />;

  return (
    <div className="owner-billing">
      {notice ? (
        <Alert tone="success" title={notice}>
          {''}
        </Alert>
      ) : null}
      <section className="owner-section" aria-labelledby="owner-plans">
        <h2 id="owner-plans">
          {t('owner_billing.plans')}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setDialog({ kind: 'plan', plan: null })}
          >
            {t('owner_billing.new_plan')}
          </Button>
        </h2>
        <div className="owner-plans">
          {plans.map((plan) => (
            <article key={plan.id} className="owner-plan">
              <header>
                <h3>{planName(plan, locale)}</h3>
                {plan.is_default ? (
                  <Badge tone="success">{t('owner_billing.default')}</Badge>
                ) : null}
                {!plan.active ? (
                  <Badge tone="cancelled">{t('owner_billing.inactive')}</Badge>
                ) : null}
              </header>
              <p className="owner-plan__price">
                {money(plan.monthly_price)} · {t('billing.period.monthly')}
                <br />
                {money(plan.yearly_price ?? plan.monthly_price)} · {t('billing.period.yearly')}
              </p>
              <p className="owner-plan__meta">
                {t(`owner_billing.pricing.${plan.pricing}`)} ·{' '}
                {plan.max_users === null
                  ? t('billing.unlimited_users')
                  : t('billing.max_users', { count: String(plan.max_users) })}
                {plan.trial_days > 0
                  ? ` · ${t('owner_billing.field.trial_days')}: ${String(plan.trial_days)}`
                  : ''}
              </p>
              <p className="owner-plan__meta">
                {plan.features.map((f) => t(`billing.feature.${f}`)).join(' + ')}
              </p>
              <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'plan', plan })}>
                {t('owner_billing.edit')}
              </Button>
            </article>
          ))}
        </div>
      </section>

      <section className="owner-section" aria-labelledby="owner-companies">
        <h2 id="owner-companies">{t('owner_billing.companies')}</h2>
        {rows.length === 0 ? (
          <p className="owner-empty">{t('owner_billing.empty')}</p>
        ) : (
          <div className="table-scroll">
            <table className="owner-table">
              <thead>
                <tr>
                  {(
                    ['company', 'plan', 'state', 'due', 'users', 'charge', 'last_paid'] as const
                  ).map((c) => (
                    <th key={c} scope="col">
                      {t(`owner_billing.col.${c}`)}
                    </th>
                  ))}
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.company_id}>
                    <td>
                      <strong>{row.company_name}</strong>
                      {row.admin_email ? (
                        <small dir="ltr" className="owner-table__sub">
                          {row.admin_email}
                        </small>
                      ) : null}
                    </td>
                    <td>
                      {row.billed
                        ? planName({ name_ar: row.plan_name_ar, name_en: row.plan_name_en }, locale)
                        : t('owner_billing.not_billed')}
                    </td>
                    <td>
                      {row.state ? (
                        <Badge tone={STATE_TONE[row.state]}>
                          {t(`billing.state.${row.state}`)}
                        </Badge>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{date(row.due_at)}</td>
                    <td>{row.active_users}</td>
                    <td>{money(row.charge_monthly)}</td>
                    <td>{date(row.last_paid_at)}</td>
                    <td className="owner-table__actions">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setDialog({ kind: 'assign', row })}
                      >
                        {t('owner_billing.assign')}
                      </Button>
                      {row.billed ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setDialog({ kind: 'payment', row })}
                        >
                          {t('owner_billing.record_payment')}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialog?.kind === 'plan' ? (
        <PlanDialog
          t={t}
          plan={dialog.plan}
          onClose={() => setDialog(null)}
          onSaved={saved}
          call={call}
        />
      ) : null}
      {dialog?.kind === 'assign' ? (
        <AssignDialog
          t={t}
          locale={locale}
          row={dialog.row}
          plans={plans}
          onClose={() => setDialog(null)}
          onSaved={saved}
          call={call}
        />
      ) : null}
      {dialog?.kind === 'payment' ? (
        <PaymentDialog
          t={t}
          row={dialog.row}
          onClose={() => setDialog(null)}
          onSaved={saved}
          call={call}
        />
      ) : null}
    </div>
  );
}

type Call = <T>(path: string, method?: 'GET' | 'POST', body?: unknown) => Promise<T>;

function useSubmit(
  t: Translator,
  onSaved: () => void,
): { busy: boolean; error: string | null; run: (fn: () => Promise<unknown>) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onSaved();
    } catch {
      setError(t('owner_billing.error'));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const numberOrNull = (value: string): number | null => (value.trim() === '' ? null : Number(value));

function PlanDialog({
  t,
  plan,
  onClose,
  onSaved,
  call,
}: {
  readonly t: Translator;
  readonly plan: Plan | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly call: Call;
}): React.JSX.Element {
  const [form, setForm] = useState({
    name_ar: plan?.name_ar ?? '',
    name_en: plan?.name_en ?? '',
    description_ar: plan?.description_ar ?? '',
    description_en: plan?.description_en ?? '',
    pricing: plan?.pricing ?? 'per_user',
    monthly_price: plan?.monthly_price ?? '',
    yearly_price: plan?.yearly_price ?? '',
    max_users:
      plan?.max_users === null || plan?.max_users === undefined ? '' : String(plan.max_users),
    trial_days: String(plan?.trial_days ?? 0),
    is_default: plan?.is_default ?? false,
    active: plan?.active ?? true,
    industry: plan?.features.includes('industry') ?? false,
  });
  const { busy, error, run } = useSubmit(t, onSaved);
  const set = (key: keyof typeof form, value: string | boolean): void =>
    setForm((f) => ({ ...f, [key]: value }));
  const submit = (): Promise<void> =>
    run(() =>
      call(plan ? `/plans/${plan.id}` : '/plans', 'POST', {
        name_ar: form.name_ar,
        name_en: form.name_en,
        description_ar: form.description_ar || null,
        description_en: form.description_en || null,
        pricing: form.pricing,
        monthly_price: Number(form.monthly_price || '0'),
        yearly_price: numberOrNull(form.yearly_price),
        max_users: numberOrNull(form.max_users),
        trial_days: Number(form.trial_days || '0'),
        is_default: form.is_default,
        active: form.active,
        features: form.industry ? ['hr', 'industry'] : ['hr'],
      }),
    );
  return (
    <Modal
      open
      title={plan ? t('owner_billing.edit') : t('owner_billing.new_plan')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('action.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit()}>
            {t('owner_billing.save')}
          </Button>
        </>
      }
    >
      <div className="owner-form">
        {error ? (
          <Alert tone="danger" title={error}>
            {''}
          </Alert>
        ) : null}
        <div className="owner-form__row">
          <Field label={t('owner_billing.field.name_ar')} required>
            <Input
              dir="rtl"
              value={form.name_ar}
              onChange={(e) => set('name_ar', e.target.value)}
              maxLength={80}
            />
          </Field>
          <Field label={t('owner_billing.field.name_en')} required>
            <Input
              dir="ltr"
              value={form.name_en}
              onChange={(e) => set('name_en', e.target.value)}
              maxLength={80}
            />
          </Field>
        </div>
        <Field label={t('owner_billing.field.description_ar')}>
          <Textarea
            dir="rtl"
            rows={2}
            value={form.description_ar}
            onChange={(e) => set('description_ar', e.target.value)}
            maxLength={500}
          />
        </Field>
        <Field label={t('owner_billing.field.description_en')}>
          <Textarea
            dir="ltr"
            rows={2}
            value={form.description_en}
            onChange={(e) => set('description_en', e.target.value)}
            maxLength={500}
          />
        </Field>
        <div className="owner-form__row">
          <Field label={t('owner_billing.field.pricing')}>
            <Select value={form.pricing} onChange={(e) => set('pricing', e.target.value)}>
              <option value="per_user">{t('owner_billing.pricing.per_user')}</option>
              <option value="flat">{t('owner_billing.pricing.flat')}</option>
            </Select>
          </Field>
          <Field label={t('owner_billing.field.max_users')} helper={t('owner_billing.blank')}>
            <Input
              type="number"
              min={1}
              dir="ltr"
              value={form.max_users}
              onChange={(e) => set('max_users', e.target.value)}
            />
          </Field>
        </div>
        <div className="owner-form__row">
          <Field label={t('owner_billing.field.monthly_price')} required>
            <Input
              type="number"
              min={0}
              step="0.01"
              dir="ltr"
              value={form.monthly_price}
              onChange={(e) => set('monthly_price', e.target.value)}
            />
          </Field>
          <Field label={t('owner_billing.field.yearly_price')}>
            <Input
              type="number"
              min={0}
              step="0.01"
              dir="ltr"
              value={form.yearly_price}
              onChange={(e) => set('yearly_price', e.target.value)}
            />
          </Field>
        </div>
        <Field label={t('owner_billing.field.trial_days')}>
          <Input
            type="number"
            min={0}
            max={365}
            dir="ltr"
            value={form.trial_days}
            onChange={(e) => set('trial_days', e.target.value)}
          />
        </Field>
        <fieldset className="owner-form__checks">
          <legend>{t('owner_billing.field.features')}</legend>
          <Choice type="checkbox" label={t('billing.feature.hr')} checked disabled />
          <Choice
            type="checkbox"
            label={t('billing.feature.industry')}
            checked={form.industry}
            onChange={(e) => set('industry', e.target.checked)}
          />
        </fieldset>
        <div className="owner-form__checks">
          <Choice
            type="checkbox"
            label={t('owner_billing.field.is_default')}
            checked={form.is_default}
            onChange={(e) => set('is_default', e.target.checked)}
          />
          <Choice
            type="checkbox"
            label={t('owner_billing.field.active')}
            checked={form.active}
            onChange={(e) => set('active', e.target.checked)}
          />
        </div>
      </div>
    </Modal>
  );
}

function AssignDialog({
  t,
  locale,
  row,
  plans,
  onClose,
  onSaved,
  call,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly row: CompanyRow;
  readonly plans: readonly Plan[];
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly call: Call;
}): React.JSX.Element {
  const [planId, setPlanId] = useState(
    row.plan_id ?? plans.find((p) => p.is_default)?.id ?? plans[0]?.id ?? '',
  );
  const [period, setPeriod] = useState(row.period ?? 'monthly');
  const [trial, setTrial] = useState('');
  const [paidUntil, setPaidUntil] = useState(row.paid_until ? row.paid_until.slice(0, 10) : '');
  const [grace, setGrace] = useState(String(row.grace_days ?? 7));
  const { busy, error, run } = useSubmit(t, onSaved);
  const submit = (): Promise<void> =>
    run(() =>
      call(`/subscriptions/${row.company_id}`, 'POST', {
        plan_id: planId,
        period,
        grace_days: Number(grace || '0'),
        ...(trial.trim() === '' ? {} : { trial_days: Number(trial) }),
        paid_until: paidUntil ? new Date(`${paidUntil}T23:59:59`).toISOString() : null,
      }),
    );
  return (
    <Modal
      open
      title={`${t('owner_billing.assign')} — ${row.company_name}`}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('action.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit()}>
            {t('owner_billing.save')}
          </Button>
        </>
      }
    >
      <div className="owner-form">
        {error ? (
          <Alert tone="danger" title={error}>
            {''}
          </Alert>
        ) : null}
        <div className="owner-form__row">
          <Field label={t('owner_billing.col.plan')}>
            <Select value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {planName(p, locale)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('billing.period_label')}>
            <Select
              value={period}
              onChange={(e) => setPeriod(e.target.value === 'yearly' ? 'yearly' : 'monthly')}
            >
              <option value="monthly">{t('billing.period.monthly')}</option>
              <option value="yearly">{t('billing.period.yearly')}</option>
            </Select>
          </Field>
        </div>
        <Field label={t('owner_billing.field.trial_days')} helper={t('owner_billing.trial_hint')}>
          <Input
            type="number"
            min={0}
            max={365}
            dir="ltr"
            value={trial}
            onChange={(e) => setTrial(e.target.value)}
          />
        </Field>
        <div className="owner-form__row">
          <Field label={t('owner_billing.paid_until')} helper={t('owner_billing.blank')}>
            <Input
              type="date"
              dir="ltr"
              value={paidUntil}
              onChange={(e) => setPaidUntil(e.target.value)}
            />
          </Field>
          <Field label={t('owner_billing.grace_days')}>
            <Input
              type="number"
              min={0}
              max={60}
              dir="ltr"
              value={grace}
              onChange={(e) => setGrace(e.target.value)}
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function PaymentDialog({
  t,
  row,
  onClose,
  onSaved,
  call,
}: {
  readonly t: Translator;
  readonly row: CompanyRow;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly call: Call;
}): React.JSX.Element {
  const [period, setPeriod] = useState<'monthly' | 'yearly'>(row.period ?? 'monthly');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit(t, onSaved);
  const submit = (): Promise<void> =>
    run(() =>
      call(`/subscriptions/${row.company_id}/payments`, 'POST', {
        period,
        ...(amount.trim() === '' ? {} : { amount: Number(amount) }),
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      }),
    );
  return (
    <Modal
      open
      title={`${t('owner_billing.record_payment')} — ${row.company_name}`}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('action.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit()}>
            {t('owner_billing.save')}
          </Button>
        </>
      }
    >
      <div className="owner-form">
        {error ? (
          <Alert tone="danger" title={error}>
            {''}
          </Alert>
        ) : null}
        <Field label={t('billing.period_label')}>
          <Select
            value={period}
            onChange={(e) => setPeriod(e.target.value === 'yearly' ? 'yearly' : 'monthly')}
          >
            <option value="monthly">{t('billing.period.monthly')}</option>
            <option value="yearly">{t('billing.period.yearly')}</option>
          </Select>
        </Field>
        <Field label={t('owner_billing.amount')} helper={t('owner_billing.amount_hint')}>
          <Input
            type="number"
            min={0}
            step="0.01"
            dir="ltr"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label={t('owner_billing.note')}>
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
