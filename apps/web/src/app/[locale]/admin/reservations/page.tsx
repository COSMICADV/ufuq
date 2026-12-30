import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantReservations } from '../../../../components/restaurant/reservations';
import '../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/reservations` — table bookings. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantReservations locale={locale} surface="admin" />;
}
