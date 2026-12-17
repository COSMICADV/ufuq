import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketTill } from '../../../../components/supermarket/till';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/till` — the supermarket till. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketTill locale={locale} surface="admin" />;
}
