import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketSales } from '../../../../components/supermarket/sales';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/sales` — till receipts: reprint, void, return. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketSales locale={locale} surface="admin" />;
}
