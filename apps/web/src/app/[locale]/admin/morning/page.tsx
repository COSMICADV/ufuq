import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { StoreMorning } from '../../../../components/supermarket/morning';
import '../../../../styles/supermarket.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/morning` — the owner's morning across every branch. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <StoreMorning locale={locale} surface="admin" />;
}
