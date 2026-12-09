import { notFound } from 'next/navigation';
import { createTranslator, isLocale, LOCALES } from '@ufuq/i18n';
import type { Metadata } from 'next';

import { LegalPage } from '../../../../components/public/legal-page';
import { LEGAL_DOCS } from '../../../../lib/company-info';
import type { LegalDoc } from '../../../../lib/company-info';
import '../../../../styles/home.css';
import '../../../../styles/site.css';

type Props = { readonly params: Promise<{ readonly locale: string; readonly doc: string }> };

const isDoc = (doc: string): doc is LegalDoc => (LEGAL_DOCS as readonly string[]).includes(doc);

export function generateStaticParams(): { locale: string; doc: string }[] {
  return LOCALES.flatMap((locale) => LEGAL_DOCS.map((doc) => ({ locale, doc })));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, doc } = await params;
  if (!isLocale(locale) || !isDoc(doc)) return {};
  return { title: `${createTranslator(locale)(`site.legal.${doc}`)} | 1to1OS` };
}

/** `/{locale}/legal/{privacy|terms|refund}` — the public policies. */
export default async function Page({ params }: Props): Promise<React.JSX.Element> {
  const { locale, doc } = await params;
  if (!isLocale(locale) || !isDoc(doc)) notFound();
  return <LegalPage locale={locale} doc={doc} />;
}
