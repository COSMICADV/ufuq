import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantCafe } from '../../../../../components/restaurant/cafe-setup';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/cafe` — the cafe setting, stations and choice groups (owner). */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantCafe locale={locale} surface="admin" />;
}
