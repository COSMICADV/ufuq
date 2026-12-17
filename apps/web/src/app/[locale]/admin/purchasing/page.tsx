import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketBuying } from '../../../../components/supermarket/buying';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/purchasing` — purchase orders, reorder suggestions and supplier bills. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketBuying locale={locale} surface="admin" />;
}
