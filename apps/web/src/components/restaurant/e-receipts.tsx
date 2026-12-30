'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { EtaSetup } from '../supermarket/eta-setup';

import { RestaurantGate, restaurantBase } from './restaurant-parts';
import type { Surface } from './restaurant-parts';

/** `/admin/restaurant/e-receipts` — e-receipts to the tax authority, for a restaurant or cafe (owner). */
export function RestaurantEReceipts({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const title = t('restaurant.e_receipts.title');
  return (
    <RestaurantGate
      locale={locale}
      title={title}
      description={t('restaurant.e_receipts.help')}
      need="owner"
      crumbs={[
        {
          label: t('restaurant.home.title'),
          href: `${restaurantBase(locale, surface)}/restaurant`,
        },
        { label: title },
      ]}
    >
      {(me) => (
        <>
          <p className="medical-callout">{t('restaurant.e_receipts.refunds')}</p>
          <EtaSetup t={t} me={me} locale={locale} />
        </>
      )}
    </RestaurantGate>
  );
}
