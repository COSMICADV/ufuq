import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { OrderPageEntry } from '../../../../components/online/menu-shop';
import '../../../../styles/shop.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string; readonly slug: string }>;
}

/** `/shop/{slug}` — a branch's public order page (no account): a restaurant's menu or a shop's shelves. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale, slug } = await params;
  if (!isLocale(locale) || !/^[a-z0-9]{6,40}$/.test(slug)) notFound();
  return <OrderPageEntry locale={locale} slug={slug} />;
}
