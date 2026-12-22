import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { MyDeliveries } from '../../../../components/supermarket/online';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/deliveries` — the rider's own deliveries. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <MyDeliveries locale={locale} surface="admin" />;
}
