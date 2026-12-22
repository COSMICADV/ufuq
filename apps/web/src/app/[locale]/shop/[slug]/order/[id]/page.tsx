import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { ShopTracking } from '../../../../../../components/online/shop';
import '../../../../../../styles/shop.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string; readonly slug: string; readonly id: string }>;
}

/** `/shop/{slug}/order/{id}` — the customer follows their order. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale, slug, id } = await params;
  if (!isLocale(locale) || !/^[a-z0-9]{6,40}$/.test(slug) || !/^[0-9a-f-]{36}$/.test(id))
    notFound();
  return <ShopTracking locale={locale} slug={slug} id={id} />;
}
