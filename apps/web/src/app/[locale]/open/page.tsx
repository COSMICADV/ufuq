import { notFound } from 'next/navigation';
import { isLocale } from '@ufuq/i18n';

import { OpenApp } from '../../../components/open-app';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/**
 * `/{locale}/open` — where the installed app starts (the manifest's
 * start_url). It sends the person straight to their own side: Personal,
 * the business, or their employee screens; sign-in when nobody is signed in.
 */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) {
    notFound();
  }
  return <OpenApp locale={locale} />;
}
