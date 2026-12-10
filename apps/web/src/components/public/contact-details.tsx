import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { COMPANY } from '../../lib/company-info';

/** The company's own contact details, shown beside the contact form. */
export function ContactDetails({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <section className="contact-details" aria-labelledby="contact-details-title">
      <h2 id="contact-details-title">{t('site.contact.title')}</h2>
      <p className="contact-details__lead">{t('site.contact.lead')}</p>
      <dl>
        <div>
          <dt>{t('site.contact.phone')}</dt>
          <dd dir="ltr">
            <a href={`tel:${COMPANY.phoneE164}`}>{COMPANY.phone}</a>
          </dd>
        </div>
        <div>
          <dt>{t('site.contact.email')}</dt>
          <dd dir="ltr">
            <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
          </dd>
        </div>
        <div>
          <dt>{t('site.contact.address')}</dt>
          <dd dir="ltr">{COMPANY.address}</dd>
        </div>
        <div>
          <dt>{t('site.contact.company')}</dt>
          <dd dir="ltr">{COMPANY.legalName}</dd>
        </div>
        <div>
          <dt>{t('site.contact.tax')}</dt>
          <dd dir="ltr">{COMPANY.taxNumber}</dd>
        </div>
      </dl>
      <p className="contact-details__hours">{t('site.contact.hours')}</p>
    </section>
  );
}
