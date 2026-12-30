import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantOffers } from '../../../../../components/restaurant/offers';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/offers` — timed prices. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantOffers locale={locale} />;
}
