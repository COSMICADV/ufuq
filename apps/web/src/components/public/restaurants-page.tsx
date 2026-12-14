import { createTranslator, publicCopy } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from '../brand-mark';
import { LanguageSwitch } from '../language-switch';
import { ThemePicker } from '../theme-picker';
import { languageNames } from '../../lib/language-names';
import { publicPath } from '../../lib/public-content';
import {
  RESTAURANT_FLOW,
  RESTAURANT_HIGHLIGHTS,
  RESTAURANT_SECTIONS,
  sectionIsSoon,
} from '../../lib/restaurant-features';

import { LegalFooter } from './legal-footer';
import { RestaurantIcon } from './restaurant-icons';

/**
 * 1to1OS Restaurants & Cafés — the public page for the food activity.
 *
 * Follows the approved information architecture: one dashboard, eight
 * sections, the path an order takes through them, and the three screens it
 * runs on. What the product does not do yet carries a "Soon" tag (see
 * `restaurant-features.ts`). Shares the home and Business frame
 * (`home.css`, `business.css`) and adds its own parts in `restaurants.css`.
 * Words come from the catalogue (`restaurants.*`).
 */

const DEVICES = ['desktop', 'tablet', 'mobile'] as const;
/** Sales by hour in the illustration: a believable lunch and dinner peak. */
const MOCK_BARS = [18, 26, 44, 72, 64, 38, 30, 46, 70, 88, 76, 50];

export function restaurantPaths(locale: Locale): {
  readonly home: string;
  readonly business: string;
  readonly login: string;
  readonly start: string;
} {
  return {
    home: publicPath(locale, 'home'),
    business: `/${locale}/business`,
    login: publicPath(locale, 'login'),
    // The existing sign-up, with the food activity already chosen.
    start: `${publicPath(locale, 'register')}?activity=food`,
  };
}

export function RestaurantsPage({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const r = (key: string): string => t(`restaurants.${key}`);
  const paths = restaurantPaths(locale);

  return (
    <div className="home biz rest">
      <a className="public-skip" href="#content">
        {publicCopy[locale].skip}
      </a>

      <header className="home-header">
        <div className="home-header__inner">
          <a
            className="home-logo biz-logo"
            href={paths.home}
            aria-label={`1to1OS — ${t('business.home')}`}
          >
            <ProductLogo product="Business" />
          </a>
          <nav className="home-nav biz-nav" aria-label={r('nav.label')}>
            <a href="#sections">{r('nav.sections')}</a>
            <a className="biz-nav__extra" href="#flow">
              {r('nav.flow')}
            </a>
            <a className="biz-nav__extra" href={paths.business}>
              {r('nav.business')}
            </a>
            <span className="biz-nav__sep" aria-hidden="true" />
            <a href={paths.login}>{r('nav.login')}</a>
          </nav>
        </div>
      </header>

      <main id="content">
        {/* ---- First screen ---- */}
        <section className="rest-hero" aria-labelledby="rest-title">
          <div className="rest-hero__text">
            <p className="rest-eyebrow">
              <RestaurantIcon name="operations" />
              {r('eyebrow')}
            </p>
            <h1 id="rest-title" className="rest-title">
              {r('headline')}
            </h1>
            <p className="rest-lead">{r('lead')}</p>
            <div className="rest-actions">
              <a className="biz-cta" href={paths.start}>
                {r('cta')}
              </a>
              <a className="rest-link" href="#sections">
                {r('ctaSecondary')}
              </a>
            </div>
          </div>

          {/* The dashboard, drawn: an illustration, not live figures. */}
          <div className="rest-mock" aria-hidden="true">
            <div className="rest-mock__bar">
              <span />
              <span />
              <span />
            </div>
            <div className="rest-mock__body">
              <div className="rest-mock__side">
                {RESTAURANT_SECTIONS.slice(0, 6).map((s) => (
                  <i key={s.key} className={`rest-accent--${s.key}`}>
                    <RestaurantIcon name={s.key} />
                  </i>
                ))}
              </div>
              <div className="rest-mock__main">
                <div className="rest-mock__kpis">
                  <div>
                    <small>{r('mock.sales')}</small>
                    <b>24,860</b>
                  </div>
                  <div>
                    <small>{r('mock.orders')}</small>
                    <b>312</b>
                  </div>
                  <div>
                    <small>{r('mock.avg')}</small>
                    <b>79.7</b>
                  </div>
                  <div>
                    <small>{r('mock.kitchen')}</small>
                    <b>8</b>
                  </div>
                </div>
                <div className="rest-mock__chart">
                  <small>{r('mock.chart')}</small>
                  <div className="rest-mock__bars">
                    {MOCK_BARS.map((h, i) => (
                      <span key={i} style={{ blockSize: `${String(h)}%` }} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ---- The eight sections ---- */}
        <section id="sections" className="rest-block" aria-labelledby="rest-sections-title">
          <div className="rest-block__head">
            <h2 id="rest-sections-title">{r('sectionsTitle')}</h2>
            <p>{r('sectionsLead')}</p>
          </div>
          <ul className="rest-sections">
            {RESTAURANT_SECTIONS.map((section) => {
              const base = `section.${section.key}`;
              const soon = sectionIsSoon(section);
              return (
                <li key={section.key} className={`rest-card rest-accent--${section.key}`}>
                  <div className="rest-card__head">
                    <span className="rest-card__icon">
                      <RestaurantIcon name={section.key} />
                    </span>
                    <div>
                      <h3>{r(`${base}.name`)}</h3>
                      <p>{r(`${base}.sub`)}</p>
                    </div>
                    {soon ? (
                      <span className="rest-soon rest-soon--head">{r('sectionSoon')}</span>
                    ) : null}
                  </div>
                  <ul className="rest-card__items">
                    {section.items.map((item) => (
                      <li key={item.key} className={item.soon ? 'is-soon' : undefined}>
                        <span>{r(`${base}.items.${item.key}`)}</span>
                        {item.soon && !soon ? <span className="rest-soon">{r('soon')}</span> : null}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </section>

        {/* ---- How an order moves ---- */}
        <section
          id="flow"
          className="rest-block rest-block--tint"
          aria-labelledby="rest-flow-title"
        >
          <div className="rest-block__head">
            <h2 id="rest-flow-title">{r('flowTitle')}</h2>
            <p>{r('flowLead')}</p>
          </div>
          <ol className="rest-flow">
            {RESTAURANT_FLOW.map((step, i) => (
              <li key={step}>
                <span className="rest-flow__num">{i + 1}</span>
                <span className="rest-flow__icon">
                  <RestaurantIcon name={step} />
                </span>
                <strong>{r(`flow.${step}.title`)}</strong>
                <span>{r(`flow.${step}.text`)}</span>
              </li>
            ))}
          </ol>
        </section>

        {/* ---- Highlights ---- */}
        <section className="rest-block" aria-labelledby="rest-highlights-title">
          <div className="rest-block__head">
            <h2 id="rest-highlights-title">{r('highlightsTitle')}</h2>
          </div>
          <ul className="rest-highlights">
            {RESTAURANT_HIGHLIGHTS.map((h) => (
              <li key={h.key}>
                <span className="rest-highlights__icon">
                  <RestaurantIcon name={h.key} />
                </span>
                <strong>
                  {r(`highlights.${h.key}.title`)}
                  {h.soon ? <span className="rest-soon">{r('soon')}</span> : null}
                </strong>
                <span>{r(`highlights.${h.key}.text`)}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* ---- Devices ---- */}
        <section
          id="devices"
          className="rest-block rest-block--tint"
          aria-labelledby="rest-devices-title"
        >
          <div className="rest-block__head">
            <h2 id="rest-devices-title">{r('devicesTitle')}</h2>
          </div>
          <ul className="rest-devices">
            {DEVICES.map((d) => (
              <li key={d}>
                <span className="rest-devices__icon">
                  <RestaurantIcon name={d} />
                </span>
                <strong>{r(`devices.${d}.title`)}</strong>
                <span>{r(`devices.${d}.text`)}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* ---- Closing ---- */}
        <section className="rest-closing" aria-labelledby="rest-closing-title">
          <h2 id="rest-closing-title">{r('closingTitle')}</h2>
          <p>{r('closingLead')}</p>
          <a className="biz-cta" href={paths.start}>
            {r('cta')}
          </a>
        </section>
      </main>

      <footer className="home-footer biz-footer">
        <div className="home-footer__inner">
          <a className="home-logo home-logo--small" href={paths.home} aria-label="1to1OS">
            <ProductLogo />
          </a>
          <nav className="home-footer__links" aria-label={t('home.footer.label')}>
            <a href={paths.home}>{t('business.home')}</a>
            <a href={paths.business}>{r('nav.business')}</a>
            <a href="#sections">{r('nav.sections')}</a>
            <a href={`/${locale}/contact`}>{t('site.nav.contact')}</a>
            <a href={paths.login}>{r('nav.login')}</a>
            <a href={paths.start}>{r('cta')}</a>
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
