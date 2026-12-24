import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantSales } from '../../../../../components/restaurant/sales';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/sales` — the owner's sales report. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantSales locale={locale} />;
}
