import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { GymDesk } from '../../../../components/gym/desk';
import '../../../../styles/supermarket.css';
import '../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/gym-desk` — the gym. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <GymDesk locale={locale} surface="admin" />;
}
