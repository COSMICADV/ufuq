import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketPromotions } from '../../../../components/supermarket/promotions';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/promotions` — offers the till applies by itself. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketPromotions locale={locale} surface="admin" />;
}
