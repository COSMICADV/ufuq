import { createTranslator, publicCopy } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from '../brand-mark';
import { LanguageSwitch } from '../language-switch';
import { languageNames } from '../../lib/language-names';
import { ThemePicker } from '../theme-picker';
import { personalIcon, personalStart } from '../../lib/personal';
import type { PersonalSection } from '../../lib/personal';
import { publicPath } from '../../lib/public-content';

import { LegalFooter } from './legal-footer';

/**
 * 1to1OS Personal — what a visitor sees before signing up: the sections the
 * account holds, which are ready and which are coming, and one button that
 * starts the free account. Shares the home page's frame (`home.css`).
 */

/** The sections shown, in the workspace's order (settings is not a service). */
const SECTIONS: readonly PersonalSection[] = [
  'expenses',
  'health',
  'car',
  'tasks',
  'calendar',
  'house',
  'notes',
  'files',
  'reports',
];

/** The sections with their own working screens today; the rest are marked "soon". */
const AVAILABLE: ReadonlySet<PersonalSection> = new Set(['expenses', 'health', 'car']);

export function PersonalPage({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const p = (key: string): string => t(`site.personal.${key}`);
  const start = personalStart(locale);
  const login = publicPath(locale, 'login');
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  return (
    <div className="home biz ppage">
      <a className="public-skip" href="#content">
        {publicCopy[locale].skip}
      </a>
      <header className="home-header">
        <div className="home-header__inner">
          <a className="home-logo biz-logo" href={publicPath(locale, 'home')} aria-label="1to1OS">
            <ProductLogo product="Personal" />
          </a>
          <nav className="home-nav biz-nav" aria-label={p('features')} dir={dir}>
            <a href="#sections">{p('features')}</a>
            <span className="biz-nav__sep" aria-hidden="true" />
            <a href={login}>{p('login')}</a>
          </nav>
          <div className="home-header__tools">
            <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
            <ThemePicker locale={locale} />
          </div>
        </div>
      </header>

      <main id="content">
        <section className="ppage-hero" aria-labelledby="ppage-title">
          <p className="ppage-hero__eyebrow">
            {p('eyebrow')} <span className="ppage-free">{p('free')}</span>
          </p>
          <h1 id="ppage-title">{p('headline')}</h1>
          <p className="ppage-hero__lead">{p('lead')}</p>
          <div className="ppage-hero__actions">
            <a className="ppage-btn ppage-btn--primary" href={start}>
              {p('cta')}
            </a>
            <a className="ppage-btn" href="#sections">
              {p('see_services')}
            </a>
          </div>
        </section>

        <section id="sections" className="ppage-sections" aria-labelledby="ppage-sections-title">
          <h2 id="ppage-sections-title">{p('sections_title')}</h2>
          <p className="ppage-sections__lead">{p('sections_lead')}</p>
          <ul className="ppage-grid">
            {SECTIONS.map((section) => (
              <li
                key={section}
                className={`ppage-card${AVAILABLE.has(section) ? '' : ' ppage-card--soon'}`}
              >
                <img src={personalIcon(section)} alt="" width={72} height={72} loading="lazy" />
                <div>
                  <h3>
                    {t(`personal.nav.${section}`)}
                    <span
                      className={AVAILABLE.has(section) ? 'ppage-tag ppage-tag--on' : 'ppage-tag'}
                    >
                      {AVAILABLE.has(section) ? p('available') : t('personal.soon')}
                    </span>
                  </h3>
                  <p>{t(`personal.about.${section}`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="ppage-privacy" aria-labelledby="ppage-privacy-title">
          <h2 id="ppage-privacy-title">{p('privacy_title')}</h2>
          <p>{p('privacy_body')}</p>
        </section>

        <section className="ppage-bottom" aria-labelledby="ppage-bottom-title">
          <h2 id="ppage-bottom-title">{p('bottom_title')}</h2>
          <p>{p('bottom_lead')}</p>
          <a className="ppage-btn ppage-btn--primary" href={start}>
            {p('cta')}
          </a>
        </section>
      </main>
      <LegalFooter locale={locale} />
    </div>
  );
}
