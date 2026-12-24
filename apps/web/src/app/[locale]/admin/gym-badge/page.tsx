import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { GymBadge } from '../../../../components/gym/door';
import '../../../../styles/supermarket.css';
import '../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/gym-badge` — a staff member's own door code. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <GymBadge locale={locale} surface="admin" />;
}
