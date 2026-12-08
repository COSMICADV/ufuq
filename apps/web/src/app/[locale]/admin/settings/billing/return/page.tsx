import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';
import { Suspense } from 'react';

import { BillingReturn } from '../../../../../../components/billing/billing-return';
import '../../../../../../styles/billing.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/settings/billing/return` — where Paymob sends the customer back. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <Suspense>
      <BillingReturn locale={locale} />
    </Suspense>
  );
}
