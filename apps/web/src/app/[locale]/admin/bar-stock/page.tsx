import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { CafeStock } from '../../../../components/restaurant/cafe-stock';
import '../../../../styles/restaurant.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/bar-stock` — waste, batch prep, counts and the cost of each drink. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <CafeStock locale={locale} surface="admin" />;
}
