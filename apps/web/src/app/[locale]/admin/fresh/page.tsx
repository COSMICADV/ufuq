import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketFresh } from '../../../../components/supermarket/fresh';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/fresh` — lots near expiry, store prices and shelf labels. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketFresh locale={locale} surface="admin" />;
}
