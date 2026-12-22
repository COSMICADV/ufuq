import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantDelivery } from '../../../../components/restaurant/delivery';
import '../../../../styles/restaurant.css';
import '../../../../styles/shop.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant-delivery` — the delivery screen: riders, the road and the riders' cash. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantDelivery locale={locale} surface="admin" />;
}
