import { notFound } from 'next/navigation';
import { createTranslator, isLocale, LOCALES } from '@ufuq/i18n';
import type { Metadata } from 'next';
import { publicMetadata } from '../../../components/public/public-site';
import { RestaurantsPage } from '../../../components/public/restaurants-page';
import '../../../styles/home.css';
import '../../../styles/business.css';
import '../../../styles/restaurants.css';

/**
 * 1to1OS Restaurants & Cafés: the public page for the food activity. Its
 * button leads into the existing sign-up with the activity already chosen.
 */
type Props = { readonly params: Promise<{ readonly locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = createTranslator(locale);
  const base = publicMetadata(locale, 'home');
  return {
    ...base,
    title: t('restaurants.title'),
    description: t('restaurants.description'),
    alternates: {
      canonical: `/${locale}/restaurants`,
      languages: Object.fromEntries([
        ...LOCALES.map((l) => [l, `/${l}/restaurants`]),
        ['x-default', '/ar/restaurants'],
      ]),
    },
    openGraph: {
      ...base.openGraph,
      title: t('restaurants.title'),
      description: t('restaurants.description'),
    },
  };
}

export default async function Page({ params }: Props): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <RestaurantsPage locale={locale} />;
}
