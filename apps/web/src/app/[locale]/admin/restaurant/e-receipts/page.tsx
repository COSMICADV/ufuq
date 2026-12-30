import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantEReceipts } from '../../../../../components/restaurant/e-receipts';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/e-receipts` — e-receipts to the tax authority (owner). */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantEReceipts locale={locale} surface="admin" />;
}
