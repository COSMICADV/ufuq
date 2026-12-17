import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { SupermarketSetup } from '../../../../components/supermarket/setup';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/supermarket` — the owner sets the supermarket up: branches, team, payment methods and barcodes. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <SupermarketSetup locale={locale} surface="admin" />;
}
