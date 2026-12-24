import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { createTranslator, isLocale } from '@ufuq/i18n';

import { MyGymScreen } from '../../../../../components/personal/gym/my-gym';
import '../../../../../styles/finance.css';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return { title: `${createTranslator(locale)('personal.nav.gym')} · 1to1OS Personal` };
}

export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <MyGymScreen locale={locale} />;
}
