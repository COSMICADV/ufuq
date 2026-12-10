'use client';

import Link from 'next/link';
import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { bannerFor } from '../../lib/billing';
import type { BillingStatus } from '../../lib/billing';
import { FreehandIcon } from '../freehand-icon';
import { Button } from '../design-system';

/** The thin strip above the workspace: a trial ending this week, or a payment overdue. */
export function BillingBanner({
  locale,
  status,
}: {
  readonly locale: Locale;
  readonly status: BillingStatus | null;
}): React.JSX.Element | null {
  const kind = bannerFor(status);
  if (!kind || !status) return null;
  // Only the administrator can act on a trial; everyone hears about an overdue payment.
  if (kind === 'trial' && !status.can_manage) return null;
  const t = createTranslator(locale);
  const when = kind === 'trial' ? status.due_at : status.lock_at;
  const date = when ? formatDate(new Date(when), { locale, timeZone: status.timezone }) : '';
  return (
    <div className={`billing-banner billing-banner--${kind}`} role="status">
      <FreehandIcon name="wallet" size={20} />
      <span>{t(kind === 'trial' ? 'billing.banner.trial' : 'billing.banner.due', { date })}</span>
      {status.can_manage ? (
        <Link href={`/${locale}/admin/settings/billing`} className="billing-banner__action">
          {t('billing.banner.action')}
        </Link>
      ) : null}
    </div>
  );
}

/** Shown instead of the workspace while the subscription is locked. */
export function BillingLock({
  locale,
  status,
}: {
  readonly locale: Locale;
  readonly status: BillingStatus;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const date = status.due_at
    ? formatDate(new Date(status.due_at), { locale, timeZone: status.timezone })
    : '';
  return (
    <section className="billing-lock" aria-labelledby="billing-lock-title">
      <span className="billing-lock__icon">
        <FreehandIcon name="wallet" size={36} />
      </span>
      <h1 id="billing-lock-title">{t('billing.lock.title')}</h1>
      <p>{status.can_manage ? t('billing.lock.admin', { date }) : t('billing.lock.member')}</p>
      {status.can_manage ? (
        <Link href={`/${locale}/admin/settings/billing`}>
          <Button tabIndex={-1}>{t('billing.lock.action')}</Button>
        </Link>
      ) : null}
    </section>
  );
}
