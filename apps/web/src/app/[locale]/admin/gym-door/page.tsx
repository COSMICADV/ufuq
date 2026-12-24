import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { GymDoor } from '../../../../components/gym/door';
import '../../../../styles/supermarket.css';
import '../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/gym-door` — the check-in screen at the entrance. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <GymDoor locale={locale} surface="admin" />;
}
