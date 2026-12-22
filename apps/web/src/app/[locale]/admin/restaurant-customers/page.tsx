import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantRegulars } from '../../../../components/restaurant/regulars';
import '../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant-customers` — regulars, their orders and their stamp card. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantRegulars locale={locale} surface="admin" />;
}
