import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { RestaurantPayments } from '../../../../../components/restaurant/payments';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/restaurant/payments` — payment methods, reasons and cashier shifts (owner). */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantPayments locale={locale} surface="admin" />;
}
