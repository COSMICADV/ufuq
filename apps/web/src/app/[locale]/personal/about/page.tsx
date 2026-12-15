import { notFound } from 'next/navigation';
import { createTranslator, isLocale, LOCALES } from '@ufuq/i18n';
import type { Metadata } from 'next';

import { publicMetadata } from '../../../../components/public/public-site';
import { PersonalPage } from '../../../../components/public/personal-page';
import '../../../../styles/home.css';
import '../../../../styles/business.css';

/** `/{locale}/personal/about` — 1to1OS Personal's services, before sign-up. */
type Props = { readonly params: Promise<{ readonly locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = createTranslator(locale);
  const base = publicMetadata(locale, 'home');
  return {
    ...base,
    title: t('site.personal.title'),
    description: t('site.personal.description'),
    alternates: {
      canonical: `/${locale}/personal/about`,
      languages: Object.fromEntries([
        ...LOCALES.map((l) => [l, `/${l}/personal/about`]),
        ['x-default', '/ar/personal/about'],
      ]),
    },
    openGraph: {
      ...base.openGraph,
      title: t('site.personal.title'),
      description: t('site.personal.description'),
    },
  };
}

export default async function Page({ params }: Props): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <PersonalPage locale={locale} />;
}
