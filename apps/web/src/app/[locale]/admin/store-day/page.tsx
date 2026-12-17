import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketDay } from '../../../../components/supermarket/day';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/store-day` — a branch's day at the tills. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketDay locale={locale} surface="admin" />;
}
