'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useEffect, useState } from 'react';

import { loadPayment } from '../../lib/billing';
import type { Payment } from '../../lib/billing';
import { Alert, Button, Card } from '../design-system';

const POLL_MS = 3000;
const POLL_LIMIT = 40;

/**
 * Where Paymob sends the customer back. The page never trusts the query
 * string Paymob appends: it asks the API, whose answer only changes when
 * Paymob's signed callback has arrived, and keeps asking for a while.
 */
export function BillingReturn({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const params = useSearchParams();
  const id = params.get('payment');
  const [payment, setPayment] = useState<Payment | null>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      tries += 1;
      try {
        const next = await loadPayment(locale, id, controller.signal);
        setPayment(next);
        if (next.status !== 'pending') return;
      } catch {
        // A transient failure is retried like a pending answer.
      }
      if (tries >= POLL_LIMIT) {
        setGaveUp(true);
        return;
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [id, locale]);

  const status = payment?.status ?? 'pending';
  const back = `/${locale}/admin/settings/billing`;
  return (
    <Card title={t('billing.return.title')} className="billing-return">
      {status === 'paid' && payment?.period_end ? (
        <Alert
          tone="success"
          title={t('billing.return.paid', {
            date: formatDate(new Date(payment.period_end), { locale, timeZone: 'Africa/Cairo' }),
          })}
        >
          {''}
        </Alert>
      ) : status === 'failed' || status === 'canceled' ? (
        <Alert tone="danger" title={t('billing.return.failed')}>
          {''}
        </Alert>
      ) : (
        <div className="billing-return__wait" role="status">
          {gaveUp ? null : <span className="spinner" aria-hidden="true" />}
          <p>{t(gaveUp || !id ? 'billing.return.pending' : 'billing.return.checking')}</p>
        </div>
      )}
      <Link href={back} className="billing-return__back">
        <Button variant={status === 'paid' ? 'primary' : 'secondary'} tabIndex={-1}>
          {t('billing.return.back')}
        </Button>
      </Link>
    </Card>
  );
}
