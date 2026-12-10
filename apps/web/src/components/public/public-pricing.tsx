'use client';

import { createTranslator, formatMoney } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useEffect, useState } from 'react';

import { apiUrl } from '../../lib/api-client';
import { planName, yearlySaving } from '../../lib/billing';
import type { Plan } from '../../lib/billing';

type PublicPlan = Pick<
  Plan,
  | 'id'
  | 'name_ar'
  | 'name_en'
  | 'description_ar'
  | 'description_en'
  | 'pricing'
  | 'monthly_price'
  | 'yearly_price'
  | 'currency'
  | 'max_users'
  | 'trial_days'
  | 'features'
  | 'free'
>;

/**
 * The Business page's pricing section. It reads the plans the owner offers
 * from the public API, so the website always shows the prices the app
 * charges.
 */
export function PublicPricing({
  locale,
  subscribePath,
}: {
  readonly locale: Locale;
  readonly subscribePath: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [plans, setPlans] = useState<readonly PublicPlan[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState<'monthly' | 'yearly'>('monthly');

  useEffect(() => {
    const controller = new AbortController();
    fetch(apiUrl('/billing/plans'), {
      headers: { 'accept-language': locale },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        setPlans(((await res.json()) as { data: PublicPlan[] }).data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
    };
  }, [locale]);

  const saving = plans ? Math.max(0, ...plans.map(yearlySaving)) : 0;

  return (
    <section id="pricing" className="site-pricing" aria-labelledby="site-pricing-title">
      <h2 id="site-pricing-title">{t('site.pricing.title')}</h2>
      <p className="site-pricing__lead">{t('site.pricing.lead')}</p>
      <div
        className="site-pricing__period"
        role="radiogroup"
        aria-label={t('billing.period_label')}
      >
        {(['monthly', 'yearly'] as const).map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={period === p}
            className={period === p ? 'is-active' : ''}
            onClick={() => setPeriod(p)}
          >
            {t(`site.pricing.${p}`)}
            {p === 'yearly' && saving > 0 ? (
              <span>{t('billing.save_percent', { percent: String(saving) })}</span>
            ) : null}
          </button>
        ))}
      </div>
      {failed ? <p className="site-pricing__status">{t('site.pricing.error')}</p> : null}
      {!plans && !failed ? (
        <p className="site-pricing__status">{t('site.pricing.loading')}</p>
      ) : null}
      {plans ? (
        <ul className="site-pricing__grid">
          {plans.map((plan) => {
            const price =
              period === 'yearly' ? (plan.yearly_price ?? plan.monthly_price) : plan.monthly_price;
            const description = locale === 'ar' ? plan.description_ar : plan.description_en;
            return (
              <li key={plan.id} className="site-plan">
                <h3>{planName(plan, locale)}</h3>
                {description ? <p className="site-plan__desc">{description}</p> : null}
                <p className="site-plan__price">
                  <strong>{formatMoney(price, plan.currency, { locale })}</strong>
                  <span>
                    {t(plan.pricing === 'flat' ? 'billing.flat_month' : 'billing.per_user_month')}
                  </span>
                </p>
                <ul className="site-plan__features">
                  <li>
                    {plan.max_users === null
                      ? t('billing.unlimited_users')
                      : t('billing.max_users', { count: String(plan.max_users) })}
                  </li>
                  {plan.features.map((f) => (
                    <li key={f}>{t(`billing.feature.${f}`)}</li>
                  ))}
                  {plan.trial_days > 0 ? (
                    <li>{t('site.pricing.trial', { days: String(plan.trial_days) })}</li>
                  ) : null}
                </ul>
                <a className="site-plan__cta" href={subscribePath}>
                  {t('site.pricing.cta')}
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="site-pricing__note">{t('site.pricing.note')}</p>
    </section>
  );
}
