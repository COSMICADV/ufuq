import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketCustomers } from '../../../../components/supermarket/customers';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/customers` — customers by phone, what they owe, payments and statements. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketCustomers locale={locale} surface="admin" />;
}
