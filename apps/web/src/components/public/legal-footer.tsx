import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { COMPANY, LEGAL_DOCS } from '../../lib/company-info';

/**
 * The company line at the foot of every public page: who runs 1to1OS, where,
 * how to reach it, the tax number, and the policies. The company line itself
 * stays in English (as registered); the links follow the page's language.
 */
export function LegalFooter({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <footer className="home-legal">
      <p lang="en" dir="ltr">
        ©{COMPANY.site} — A Product by {COMPANY.legalName} · {COMPANY.address}
      </p>
      <p lang="en" dir="ltr">
        Tel.: <a href={`tel:${COMPANY.phoneE164}`}>{COMPANY.phone}</a> · Email:{' '}
        <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> · Tax Registration No.:{' '}
        {COMPANY.taxNumber}
      </p>
      <nav className="home-legal__links" aria-label={t('site.legal.label')}>
        <a href={`/${locale}/business#pricing`}>{t('site.nav.pricing')}</a>
        <a href={`/${locale}/contact`}>{t('site.nav.contact')}</a>
        {LEGAL_DOCS.map((doc) => (
          <a key={doc} href={`/${locale}/legal/${doc}`}>
            {t(`site.legal.${doc}`)}
          </a>
        ))}
      </nav>
    </footer>
  );
}
