import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { ShopPage } from '../../../../components/online/shop';
import '../../../../styles/shop.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string; readonly slug: string }>;
}

/** `/shop/{slug}` — a branch's public order page (no account). */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale, slug } = await params;
  if (!isLocale(locale) || !/^[a-z0-9]{6,40}$/.test(slug)) notFound();
  return <ShopPage locale={locale} slug={slug} />;
}
