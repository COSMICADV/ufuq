import { createTranslator, getDirection, publicCopy } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from '../brand-mark';
import { FreehandIcon } from '../freehand-icon';
import { LanguageSwitch } from '../language-switch';
import { languageNames } from '../../lib/language-names';
import { ThemePicker } from '../theme-picker';
import { publicPath } from '../../lib/public-content';

import { LegalFooter } from './legal-footer';
import { ProductArt } from './business-art';
import { ACTIVITIES } from '../../lib/business-activities';
import type { FreehandIconName } from '../freehand-icon';

/**
 * The home page, the second screen of 1to1OS (after the language choice at
 * `/`): what 1to1OS does in two lines with a picture of the app, the two
 * products with what each holds, three steps to start, and a closing strip.
 * Sign-in sits in the header. Business opens sign-up's first question;
 * Personal opens its own page.
 *
 * Every word comes from the i18n catalogue (`entry.*`), so all five languages
 * share this one component.
 */

/** Where each door leads. */
export function homePaths(locale: Locale): {
  readonly home: string;
  readonly business: string;
  readonly personal: string;
  readonly login: string;
  readonly register: string;
} {
  const login = publicPath(locale, 'login');
  return {
    home: publicPath(locale, 'home'),
    // The Business page: its sections, the activity choice, then sign-up.
    // Business leads straight into sign-up's first question: what business.
    business: `/${locale}/register`,
    // Personal's services first; sign-up is one button from there.
    personal: `/${locale}/personal/about`,
    login,
    register: publicPath(locale, 'register'),
  };
}

type Feature = readonly [FreehandIconName, string];

const BUSINESS: readonly Feature[] = [
  ['users', 'biz_team'],
  ['checkbox', 'biz_tasks'],
  ['box', 'biz_stock'],
  ['coins', 'biz_pos'],
  ['wallet', 'biz_payroll'],
  ['chart', 'biz_reports'],
];
const PERSONAL: readonly Feature[] = [
  ['checkbox', 'me_tasks'],
  ['wallet', 'me_expenses'],
  ['calendar', 'me_calendar'],
  ['home', 'me_house'],
  ['document', 'me_files'],
  ['chart', 'me_reports'],
];

type T = ReturnType<typeof createTranslator>;

/** A small, true-to-life picture of the app: Business on a screen, Personal on a phone. */
function AppPicture({ t }: { readonly t: T }): React.JSX.Element {
  const nav: readonly [FreehandIconName, string][] = [
    ['home', t('shell.nav.home')],
    ['users', t('shell.nav.employees')],
    ['clock', t('shell.nav.attendance')],
    ['checkbox', t('shell.nav.tasks')],
    ['message', t('shell.nav.requests')],
    ['wallet', t('shell.nav.payroll')],
    ['box', t('shell.nav.inventory')],
  ];
  const actions: readonly [FreehandIconName, string][] = [
    ['clock', t('entry.mock_attendance')],
    ['coins', t('entry.mock_sale')],
    ['checkbox', t('entry.mock_task')],
    ['users', t('entry.mock_employee')],
  ];
  const rows: readonly [FreehandIconName, string, string][] = [
    ['checkbox', t('entry.mock_bill'), t('entry.mock_bill_when')],
    ['wallet', t('entry.mock_month'), t('entry.mock_month_amount')],
    ['calendar', t('entry.mock_doctor'), t('entry.mock_doctor_when')],
  ];
  const bars = [6, 18, 44, 62, 48, 40, 58, 72, 55, 66, 88, 79, 50];
  return (
    <figure className="home-shot" role="img" aria-label={t('entry.picture')}>
      <div className="home-shot__screen" aria-hidden="true">
        <div className="home-shot__dots">
          <i />
          <i />
          <i />
        </div>
        <div className="home-shot__app">
          <div className="home-shot__nav">
            {nav.map(([icon, label], i) => (
              <span key={label} className={i === 0 ? 'is-on' : undefined}>
                <FreehandIcon name={icon} size={16} />
                {label}
              </span>
            ))}
          </div>
          <div className="home-shot__main">
            <strong>{t('entry.mock_question')}</strong>
            <div className="home-shot__actions">
              {actions.map(([icon, label]) => (
                <span key={label}>
                  <i>
                    <FreehandIcon name={icon} size={20} />
                  </i>
                  {label}
                </span>
              ))}
            </div>
            <div className="home-shot__chart">
              <p>
                <span>{t('entry.mock_sales')}</span>
                <b>{t('entry.mock_amount')}</b>
              </p>
              <div>
                {bars.map((h, i) => (
                  <i
                    key={i}
                    className={i === 10 ? 'is-top' : undefined}
                    style={{ blockSize: `${String(h)}%` }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="home-shot__phone" aria-hidden="true">
        <div>
          <small dir="ltr">1to1OS Personal</small>
          <strong>{t('entry.mock_hello')}</strong>
          {rows.map(([icon, label, note]) => (
            <span key={label}>
              <i>
                <FreehandIcon name={icon} size={16} />
              </i>
              <b>{label}</b>
              <em>{note}</em>
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

function ProductCard({
  t,
  href,
  product,
  line,
  features,
  cta,
  children,
}: {
  readonly t: T;
  readonly href: string;
  readonly product: 'Business' | 'Personal';
  readonly line: string;
  readonly features: readonly Feature[];
  readonly cta: string;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <a className={`home-card home-card--${product.toLowerCase()}`} href={href}>
      <span className="home-card__head">
        <span className="home-card__art">
          <ProductArt product={product === 'Business' ? 'business' : 'personal'} />
        </span>
        <span className="home-card__names">
          <strong dir="ltr" lang="en">
            1to1OS <span>{product}</span>
          </strong>
          <span>{line}</span>
        </span>
      </span>
      <span className="home-card__features">
        {features.map(([icon, key]) => (
          <span key={key}>
            <FreehandIcon name={icon} size={20} />
            {t(`entry.${key}`)}
          </span>
        ))}
      </span>
      {children}
      <span className="home-card__go">
        {cta}
        <FreehandIcon name="chevron" size={24} />
      </span>
    </a>
  );
}

export function HomePage({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const paths = homePaths(locale);
  const steps = [
    [t('entry.step1'), t('entry.step1_text')],
    [t('entry.step2'), t('entry.step2_text')],
    [t('entry.step3'), t('entry.step3_text')],
  ] as const;

  return (
    <div className="home home--v2" dir={getDirection(locale)}>
      <a className="public-skip" href="#content">
        {publicCopy[locale].skip}
      </a>

      <header className="home-header">
        <div className="home-header__inner">
          <a className="home-logo" href="/" aria-label={`1to1OS — ${t('entry.languages')}`}>
            <ProductLogo />
          </a>
          <div className="home-header__tools">
            <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
            <ThemePicker locale={locale} />
            <a className="home-login" href={paths.login}>
              <FreehandIcon name="logout" size={20} />
              {t('entry.login')}
            </a>
          </div>
        </div>
      </header>

      <main id="content">
        <section className="home-top" aria-labelledby="home-title">
          <div className="home-top__text">
            <p className="home-badge">{t('entry.badge')}</p>
            <h1 id="home-title" className="home-top__title">
              {t('entry.headlineStart')}
              <span className="home-top__mark">{t('entry.headlineMark')}</span>
              {t('entry.headlineJoin')}
              <br />
              {t('entry.headlineEnd').trim()}
            </h1>
            <p className="home-top__lead">
              {t('entry.lead_work')}
              <br />
              {t('entry.lead_home')}
            </p>
            <div className="home-top__buttons">
              <a className="home-button home-button--solid" href={paths.business}>
                {t('entry.start_business')}
              </a>
              <a className="home-button" href={paths.personal}>
                {t('entry.start_personal')}
              </a>
            </div>
            <ul className="home-top__points">
              <li>{t('entry.point_devices')}</li>
              <li>{t('entry.point_hardware')}</li>
              <li>{t('entry.point_languages')}</li>
            </ul>
          </div>
          <AppPicture t={t} />
        </section>

        <section className="home-choose" aria-labelledby="home-choose-title">
          <h2 id="home-choose-title">{t('entry.choose_title')}</h2>
          <p>{t('entry.choose_lead')}</p>
          <div className="home-cards">
            <ProductCard
              t={t}
              href={paths.business}
              product="Business"
              line={t('entry.business_line')}
              features={BUSINESS}
              cta={t('entry.start_business')}
            >
              <span className="home-card__fits">
                <small>{t('entry.fits')}</small>
                {ACTIVITIES.filter((a) => a.id !== 'other').map((a) => (
                  <img
                    key={a.id}
                    src={a.icon}
                    alt={t(`activity.${a.id}.name`)}
                    title={t(`activity.${a.id}.name`)}
                    width={46}
                    height={34}
                    loading="lazy"
                  />
                ))}
              </span>
            </ProductCard>
            <ProductCard
              t={t}
              href={paths.personal}
              product="Personal"
              line={t('entry.personal_line')}
              features={PERSONAL}
              cta={t('entry.start_personal')}
            />
          </div>
        </section>

        <section className="home-steps" aria-labelledby="home-steps-title">
          <h2 id="home-steps-title">{t('entry.steps_title')}</h2>
          <ol>
            {steps.map(([title, text]) => (
              <li key={title}>
                <strong>{title}</strong>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="home-band" aria-labelledby="home-band-title">
          <div>
            <h2 id="home-band-title">{t('entry.band_title')}</h2>
            <p>{t('entry.band_text')}</p>
          </div>
          <div className="home-band__buttons">
            <a className="home-button home-button--solid" href={paths.business}>
              {t('entry.start_business')}
            </a>
            <a className="home-button home-button--ghost" href={paths.login}>
              {t('entry.login')}
            </a>
          </div>
        </section>
      </main>
      <LegalFooter locale={locale} />
    </div>
  );
}
