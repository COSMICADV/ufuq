import { createTranslator, publicCopy } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from '../brand-mark';
import { LanguageSwitch } from '../language-switch';
import { languageNames } from '../../lib/language-names';
import { ThemePicker } from '../theme-picker';
import { publicPath } from '../../lib/public-content';

import { BusinessActivities } from './business-activities';
import { LegalFooter } from './legal-footer';
import { PublicPricing } from './public-pricing';
import { SectionArt } from './business-art';
import type { SectionKey } from './business-art';

/**
 * 1to1OS Business — the page a visitor reaches after choosing Business on the
 * home page, before subscribing. One subscription holds five sections: the page
 * shows them so the plan is understood, and one button starts the subscription.
 *
 * The sections are shown, not linked: choosing a plan happens from "Start
 * subscription". It shares the home page's frame (`home.css`) and adds its own
 * parts in `business.css`. Words come from the i18n catalogue (`business.*`).
 */

/** The five sections, in reading order: the first sits at the start of the line (the right in Arabic). */
const SECTIONS: readonly SectionKey[] = ['team', 'tasks', 'inventory', 'reports', 'pos'];

/**
 * Where each section sits around the centre tile, on a 1200 × 540 canvas, counted
 * from the start of the line: on an arc over the tile, the first section at the
 * start (the right in Arabic), the last at the end.
 */
const HUB: readonly { readonly x: number; readonly y: number }[] = [
  { x: 190, y: 420 },
  { x: 310, y: 229 },
  { x: 600, y: 150 },
  { x: 890, y: 229 },
  { x: 1010, y: 420 },
];

export function businessPaths(locale: Locale): {
  readonly home: string;
  readonly login: string;
  readonly subscribe: string;
} {
  return {
    home: publicPath(locale, 'home'),
    login: publicPath(locale, 'login'),
    // The project's existing sign-up: a company's request for its workspace.
    subscribe: publicPath(locale, 'register'),
  };
}

export function BusinessPage({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const b = (key: string): string => t(`business.${key}`);
  const paths = businessPaths(locale);
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  return (
    <div className="home biz">
      <a className="public-skip" href="#content">
        {publicCopy[locale].skip}
      </a>

      <header className="home-header">
        <div className="home-header__inner">
          <a className="home-logo biz-logo" href={paths.home} aria-label={`1to1OS — ${b('home')}`}>
            <ProductLogo product="Business" />
          </a>
          <nav className="home-nav biz-nav" aria-label={b('nav.label')} dir={dir}>
            <a href="#sections">{b('nav.features')}</a>
            <a className="biz-nav__extra" href={`/${locale}/restaurants`}>
              {t('restaurants.nav.label')}
            </a>
            <a className="biz-nav__extra" href="#pricing">
              {t('site.nav.pricing')}
            </a>
            <a className="biz-nav__extra" href={`/${locale}/contact`}>
              {t('site.nav.contact')}
            </a>
            <span className="biz-nav__sep" aria-hidden="true" />
            <a href={paths.login}>{b('nav.login')}</a>
          </nav>
        </div>
      </header>

      <main id="content">
        <section className="biz-hero" aria-labelledby="biz-title">
          <h1 id="biz-title" className="biz-title">
            <span className="biz-title__line">{b('headlineLine1')}</span> {b('headlineStart')}
            <span className="biz-title__mark">{b('headlineMark')}</span>
            {b('headlineEnd')}
          </h1>
          <p className="biz-lead">{b('lead')}</p>
          <a className="biz-cta" href={paths.subscribe}>
            {b('cta')}
          </a>
        </section>

        <section id="sections" className="biz-sections" aria-labelledby="biz-sections-title">
          <h2 id="biz-sections-title">{b('sectionsTitle')}</h2>
          {/* The five sections around one tile: everything in one place. */}
          <div className="biz-hub">
            <svg
              className="biz-hub__lines"
              viewBox="0 0 1200 540"
              aria-hidden="true"
              focusable="false"
            >
              {HUB.map(({ x, y }) => (
                <g key={`${x}-${y}`}>
                  <path d={`M600 420L${x} ${y}`} />
                  <circle cx={(600 + x) / 2} cy={(420 + y) / 2} r="7" />
                </g>
              ))}
            </svg>
            <ul className="biz-strip">
              {SECTIONS.map((key, i) => (
                <li
                  key={key}
                  style={
                    {
                      '--hub-x': `${(HUB[i]?.x ?? 0) / 12}%`,
                      '--hub-y': `${((HUB[i]?.y ?? 0) / 540) * 100}%`,
                    } as React.CSSProperties
                  }
                >
                  <span className="biz-strip__art">
                    <SectionArt section={key} />
                  </span>
                  <span className="biz-strip__name">{b(key)}</span>
                </li>
              ))}
            </ul>
            <span className="biz-hub__core" dir="ltr" aria-hidden="true">
              <strong>1to1</strong>
              <span>OS</span>
            </span>
          </div>
        </section>

        {/* Right after the features: the activity, carried into sign-up. */}
        <BusinessActivities locale={locale} registerPath={paths.subscribe} />

        <PublicPricing locale={locale} subscribePath={paths.subscribe} />
      </main>

      <footer className="home-footer biz-footer">
        <div className="home-footer__inner">
          <a className="home-logo home-logo--small" href={paths.home} aria-label="1to1OS">
            <ProductLogo />
          </a>
          <nav className="home-footer__links" aria-label={t('home.footer.label')}>
            <a href={paths.home}>{b('home')}</a>
            <a href="#sections">{b('nav.features')}</a>
            <a href={`/${locale}/restaurants`}>{t('restaurants.nav.label')}</a>
            <a href="#pricing">{t('site.nav.pricing')}</a>
            <a href={`/${locale}/contact`}>{t('site.nav.contact')}</a>
            <a href={paths.login}>{b('nav.login')}</a>
            <a href={paths.subscribe}>{b('cta')}</a>
          </nav>
          <div className="home-footer__prefs" role="group" aria-label={t('home.footer.prefs')}>
            <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
            <ThemePicker locale={locale} />
          </div>
          <p className="home-footer__rights">
            {t('home.footer.rights', { year: String(new Date().getFullYear()) })}
          </p>
        </div>
      </footer>
      <LegalFooter locale={locale} />
    </div>
  );
}
