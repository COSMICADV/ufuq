'use client';

import { createTranslator, formatDate, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import {
  loadBilling,
  planName,
  startCheckout,
  switchToFree,
  yearlySaving,
} from '../../lib/billing';
import type {
  BillingPeriod,
  BillingSummary,
  Payment,
  Plan,
  SubscriptionInfo,
} from '../../lib/billing';
import { Alert, Badge, Button, Card, DataTable, Modal } from '../design-system';
import { describeError, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

const STATE_TONE = {
  free: 'info',
  trialing: 'info',
  active: 'success',
  past_due: 'warning',
  locked: 'danger',
} as const;

const PAYMENT_TONE = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  canceled: 'cancelled',
} as const;

/** Settings → Subscription & billing. */
export function BillingSettings({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadBilling(locale, signal), [locale]);
  const resource = useResource(load);
  if (resource.state.status === 'loading') return <LoadingState t={t} rows={8} />;
  if (resource.state.status === 'error')
    return <ErrorState t={t} error={resource.state.error} onRetry={resource.reload} />;
  return <Billing locale={locale} summary={resource.state.value} onChanged={resource.reload} />;
}

function Billing({
  locale,
  summary,
  onChanged,
}: {
  readonly locale: Locale;
  readonly summary: BillingSummary;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const sub = summary.subscription;
  const [period, setPeriod] = useState<BillingPeriod>(sub.period ?? 'monthly');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<Payment | null>(null);
  const date = (iso: string): string =>
    formatDate(new Date(iso), { locale, timeZone: summary.timezone });
  const money = (amount: string, currency = 'EGP'): string =>
    formatMoney(amount, currency, { locale });
  const maxSaving = Math.max(0, ...summary.plans.map(yearlySaving));
  const providerName = summary.provider === 'xpay' ? 'XPay' : 'Paymob';

  const pay = async (plan: Plan): Promise<void> => {
    setBusy(plan.id);
    setError(null);
    setNotice(null);
    try {
      const { checkout_url } = await startCheckout(locale, plan.id, period);
      setNotice(t('billing.redirecting', { provider: providerName }));
      window.location.assign(checkout_url);
    } catch (e) {
      setError(describeError(e, t));
      setBusy(null);
    }
  };
  const free = async (plan: Plan): Promise<void> => {
    setBusy(plan.id);
    setError(null);
    try {
      await switchToFree(locale, plan.id);
      setNotice(t('billing.switched', { plan: planName(plan, locale) }));
      onChanged();
    } catch (e) {
      setError(describeError(e, t));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="billing">
      {error ? (
        <Alert tone="danger" title={error}>
          {''}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" title={notice}>
          {''}
        </Alert>
      ) : null}

      <StatusCard t={t} sub={sub} users={summary.active_users} date={date} locale={locale} />

      <section className="billing-plans" aria-labelledby="billing-plans-title">
        <header className="billing-plans__head">
          <h2 id="billing-plans-title">{t('billing.period_label')}</h2>
          <div className="billing-period" role="radiogroup" aria-label={t('billing.period_label')}>
            {(['monthly', 'yearly'] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={period === p}
                className={period === p ? 'is-active' : ''}
                onClick={() => setPeriod(p)}
              >
                {t(`billing.period.${p}`)}
                {p === 'yearly' && maxSaving > 0 ? (
                  <span className="billing-period__save">
                    {t('billing.save_percent', { percent: String(maxSaving) })}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </header>
        {!summary.online_payment ? (
          <Alert tone="info" title={t('billing.online_off')}>
            {''}
          </Alert>
        ) : null}
        <div className="billing-plans__grid">
          {summary.plans.map((plan) => {
            const current = sub.billed && sub.plan_id === plan.id;
            const tooMany = plan.max_users !== null && summary.active_users > plan.max_users;
            const perMonth =
              period === 'yearly' ? (plan.yearly_price ?? plan.monthly_price) : plan.monthly_price;
            const total = period === 'yearly' ? plan.charge_yearly : plan.charge_monthly;
            const description = locale === 'ar' ? plan.description_ar : plan.description_en;
            return (
              <article
                key={plan.id}
                className={`billing-plan${current ? ' billing-plan--current' : ''}`}
              >
                <header>
                  <h3>{planName(plan, locale)}</h3>
                  {current ? <Badge tone="success">{t('billing.current')}</Badge> : null}
                </header>
                {description ? <p className="billing-plan__desc">{description}</p> : null}
                <p className="billing-plan__price">
                  <strong>{money(perMonth, plan.currency)}</strong>
                  <span>
                    {t(plan.pricing === 'flat' ? 'billing.flat_month' : 'billing.per_user_month')}
                  </span>
                </p>
                {!plan.free && total ? (
                  <p className="billing-plan__total">
                    {t(period === 'yearly' ? 'billing.total_yearly' : 'billing.total_monthly', {
                      amount: money(total, plan.currency),
                      count: String(Math.max(1, summary.active_users)),
                    })}
                  </p>
                ) : null}
                <ul className="billing-plan__features">
                  <li>
                    {plan.max_users === null
                      ? t('billing.unlimited_users')
                      : t('billing.max_users', { count: String(plan.max_users) })}
                  </li>
                  {plan.features.map((f) => (
                    <li key={f}>{t(`billing.feature.${f}`)}</li>
                  ))}
                </ul>
                <div className="billing-plan__action">
                  {tooMany ? (
                    <p className="billing-plan__note">
                      {t('billing.too_many_users', { count: String(plan.max_users) })}
                    </p>
                  ) : plan.free ? (
                    current ? null : (
                      <Button
                        variant="secondary"
                        loading={busy === plan.id}
                        disabled={busy !== null}
                        onClick={() => void free(plan)}
                      >
                        {t('billing.switch_free')}
                      </Button>
                    )
                  ) : (
                    <Button
                      variant={current ? 'primary' : 'secondary'}
                      loading={busy === plan.id}
                      disabled={busy !== null || !summary.online_payment}
                      onClick={() => void pay(plan)}
                    >
                      {t('billing.pay', { amount: money(total ?? '0', plan.currency) })}
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        {summary.online_payment ? (
          <p className="billing-secure">{t('billing.secure_note', { provider: providerName })}</p>
        ) : null}
      </section>

      <Card title={t('billing.payments')}>
        {summary.payments.length === 0 ? (
          <p className="billing-empty">{t('billing.no_payments')}</p>
        ) : (
          <DataTable
            headers={[
              t('billing.col.date'),
              t('billing.col.invoice'),
              t('billing.col.plan'),
              t('billing.col.period'),
              t('billing.col.amount'),
              t('billing.col.method'),
              t('billing.col.status'),
              '',
            ]}
            rows={summary.payments.map((p) => [
              date(p.paid_at ?? p.created_at),
              <span key="n" dir="ltr" className="billing-nowrap">
                {p.invoice_number ?? '—'}
              </span>,
              planName({ name_ar: p.plan_name_ar, name_en: p.plan_name_en }, locale),
              t(`billing.period.${p.period}`),
              money(p.amount, p.currency),
              p.method !== 'manual' && p.card_last4
                ? `${t(`billing.method.${p.method}`)} · ${p.card_last4}`
                : t(`billing.method.${p.method}`),
              <Badge key="s" tone={PAYMENT_TONE[p.status]}>
                {t(`billing.status.${p.status}`)}
              </Badge>,
              p.status === 'paid' ? (
                <Button key="i" size="sm" variant="ghost" onClick={() => setInvoice(p)}>
                  {t('billing.view_invoice')}
                </Button>
              ) : null,
            ])}
          />
        )}
      </Card>

      <Modal
        open={invoice !== null}
        title={
          invoice?.invoice_number
            ? t('billing.invoice_title', { number: invoice.invoice_number })
            : t('billing.view_invoice')
        }
        onClose={() => setInvoice(null)}
        closeLabel={t('action.close')}
        footer={<Button onClick={() => window.print()}>{t('billing.print')}</Button>}
      >
        {invoice ? (
          <Invoice
            t={t}
            locale={locale}
            payment={invoice}
            company={summary.company_name}
            date={date}
            money={money}
          />
        ) : null}
      </Modal>
    </div>
  );
}

function StatusCard({
  t,
  sub,
  users,
  date,
  locale,
}: {
  readonly t: Translator;
  readonly sub: SubscriptionInfo;
  readonly users: number;
  readonly date: (iso: string) => string;
  readonly locale: Locale;
}): React.JSX.Element {
  if (!sub.billed || !sub.state) {
    return (
      <Card title={t('billing.current_plan')}>
        <p className="billing-status__line">{t('billing.not_billed')}</p>
      </Card>
    );
  }
  const lines: string[] = [];
  if (sub.state === 'trialing' && sub.trial_ends_at)
    lines.push(t('billing.trial_ends', { date: date(sub.trial_ends_at) }));
  if (sub.state === 'active' && sub.paid_until)
    lines.push(t('billing.paid_until', { date: date(sub.paid_until) }));
  if ((sub.state === 'past_due' || sub.state === 'locked') && sub.due_at)
    lines.push(t('billing.due_since', { date: date(sub.due_at) }));
  if ((sub.state === 'past_due' || sub.state === 'trialing') && sub.lock_at)
    lines.push(t('billing.locks_on', { date: date(sub.lock_at) }));
  return (
    <Card
      title={t('billing.current_plan')}
      className={`billing-status billing-status--${sub.state}`}
    >
      <div className="billing-status__head">
        <strong className="billing-status__plan">
          {planName(
            { name_ar: sub.plan_name_ar ?? null, name_en: sub.plan_name_en ?? null },
            locale,
          )}
        </strong>
        <Badge tone={STATE_TONE[sub.state]}>{t(`billing.state.${sub.state}`)}</Badge>
        {sub.period && sub.state !== 'free' ? (
          <span className="billing-status__period">{t(`billing.period.${sub.period}`)}</span>
        ) : null}
      </div>
      {lines.map((line) => (
        <p key={line} className="billing-status__line">
          {line}
        </p>
      ))}
      <p className="billing-status__users">{t('billing.active_users', { count: String(users) })}</p>
    </Card>
  );
}

function Invoice({
  t,
  locale,
  payment,
  company,
  date,
  money,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly payment: Payment;
  readonly company: string;
  readonly date: (iso: string) => string;
  readonly money: (amount: string, currency?: string) => string;
}): React.JSX.Element {
  return (
    <div className="billing-invoice" id="billing-invoice">
      <header className="billing-invoice__head">
        <strong>1to1OS</strong>
        <span>
          {t('billing.paid_until', { date: payment.period_end ? date(payment.period_end) : '—' })}
        </span>
      </header>
      <dl className="billing-invoice__facts">
        <div>
          <dt>{t('billing.invoice_to')}</dt>
          <dd>{company}</dd>
        </div>
        {payment.paid_at ? (
          <div>
            <dt>{t('billing.col.date')}</dt>
            <dd>{t('billing.invoice_paid_on', { date: date(payment.paid_at) })}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('billing.col.method')}</dt>
          <dd>
            {t(`billing.method.${payment.method}`)}
            {payment.card_last4 ? ` · ${t('billing.card', { last4: payment.card_last4 })}` : ''}
          </dd>
        </div>
      </dl>
      <table className="billing-invoice__lines">
        <tbody>
          <tr>
            <td>
              {t('billing.invoice_item', {
                plan: planName(
                  { name_ar: payment.plan_name_ar, name_en: payment.plan_name_en },
                  locale,
                ),
                period: t(`billing.period.${payment.period}`),
              })}
              <small>
                {payment.period_start && payment.period_end
                  ? t('billing.invoice_period', {
                      start: date(payment.period_start),
                      end: date(payment.period_end),
                    })
                  : ''}
                {' · '}
                {t('billing.invoice_users', { count: String(payment.users) })}
              </small>
            </td>
            <td className="billing-invoice__amount">{money(payment.amount, payment.currency)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t('billing.invoice_total')}</th>
            <td className="billing-invoice__amount">{money(payment.amount, payment.currency)}</td>
          </tr>
        </tfoot>
      </table>
      {payment.note ? <p className="billing-invoice__note">{payment.note}</p> : null}
    </div>
  );
}
