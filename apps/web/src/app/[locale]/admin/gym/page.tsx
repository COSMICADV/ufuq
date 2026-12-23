import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { GymSetup } from '../../../../components/gym/setup';
import '../../../../styles/supermarket.css';
import '../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/gym` — the gym. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <GymSetup locale={locale} surface="admin" />;
}
