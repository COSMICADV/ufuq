import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { createTranslator, isLocale } from '@ufuq/i18n';

import { JoinGym } from '../../../../../components/gym/join';
import '../../../../../styles/supermarket.css';
import '../../../../../styles/gym.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string; readonly token: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return {
    title: `${createTranslator(locale)('gym.join.title')} · 1to1OS`,
    robots: { index: false },
  };
}

/** `/{locale}/join/gym/{token}` — public: a gym's invite to a member. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale, token } = await params;
  if (!isLocale(locale) || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) notFound();
  return (
    <main className="auth-page">
      <JoinGym locale={locale} token={token} />
    </main>
  );
}
