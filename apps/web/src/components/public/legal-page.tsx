import { createTranslator, formatDate, getDirection, publicCopy } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from '../brand-mark';
import { LanguageSwitch } from '../language-switch';
import { languageNames } from '../../lib/language-names';
import { ThemePicker } from '../theme-picker';
import { COMPANY, LEGAL_DOCS } from '../../lib/company-info';
import type { LegalDoc } from '../../lib/company-info';

import { LegalFooter } from './legal-footer';

/** When the policies were last changed; shown on each one. */
const UPDATED = new Date('2026-12-10T00:00:00Z');

/** One public policy: privacy, terms of service, or refunds and cancellation. */
export function LegalPage({
  locale,
  doc,
}: {
  readonly locale: Locale;
  readonly doc: LegalDoc;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const count = Number(t(`site.legal.${doc}_count`));
  const sections = Array.from({ length: count }, (_, i) => i + 1);
  return (
    <div className="home site-legal" dir={getDirection(locale)}>
      <a className="public-skip" href="#content">
        {publicCopy[locale].skip}
      </a>
      <header className="home-header">
        <div className="home-header__inner">
          <a className="home-logo" href={`/${locale}`} aria-label="1to1OS">
            <ProductLogo />
          </a>
          <div className="home-header__tools">
            <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
            <ThemePicker locale={locale} />
          </div>
        </div>
      </header>
      <main id="content" className="site-legal__main">
        <nav className="site-legal__tabs" aria-label={t('site.legal.label')}>
          {LEGAL_DOCS.map((d) => (
            <a key={d} href={`/${locale}/legal/${d}`} aria-current={d === doc ? 'page' : undefined}>
              {t(`site.legal.${d}`)}
            </a>
          ))}
        </nav>
        <article>
          <h1>{t(`site.legal.${doc}`)}</h1>
          <p className="site-legal__updated">
            {t('site.legal.updated', {
              date: formatDate(UPDATED, { locale, timeZone: 'Africa/Cairo' }),
            })}
          </p>
          {sections.map((n) => (
            <section key={n}>
              <h2>{t(`site.legal.${doc}_${String(n)}_title`)}</h2>
              <p>{t(`site.legal.${doc}_${String(n)}_body`)}</p>
            </section>
          ))}
          <section className="site-legal__contact">
            <h2>{t('site.contact.title')}</h2>
            <p dir="ltr">
              {COMPANY.legalName} · {COMPANY.address} · Tel.:{' '}
              <a href={`tel:${COMPANY.phoneE164}`}>{COMPANY.phone}</a> · Email:{' '}
              <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
            </p>
          </section>
        </article>
      </main>
      <LegalFooter locale={locale} />
    </div>
  );
}
