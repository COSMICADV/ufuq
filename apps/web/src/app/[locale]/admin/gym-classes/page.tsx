import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { GymClasses } from '../../../../components/gym/classes';
import '../../../../styles/supermarket.css';
import '../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/gym-classes` — the gym. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <GymClasses locale={locale} surface="admin" />;
}
