import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketOnline } from '../../../../components/supermarket/online';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/online` — online orders: picking, riders and riders' cash. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketOnline locale={locale} surface="admin" />;
}
