import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { MyRides } from '../../../../components/restaurant/delivery';
import '../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/app/rides` — a restaurant rider's own orders. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <MyRides locale={locale} surface="app" />;
}
