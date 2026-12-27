import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantBuying } from '../../../../../components/supermarket/buying';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/buying` — the owner buys from suppliers. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantBuying locale={locale} />;
}
