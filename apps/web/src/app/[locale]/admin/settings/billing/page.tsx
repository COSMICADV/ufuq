import { notFound } from 'next/navigation';
import { createTranslator, isLocale } from '@ufuq/i18n';

import { BillingSettings } from '../../../../../components/billing/billing-settings';
import { SettingsHeading, SettingsShell } from '../../../../../components/settings/settings-shell';
import '../../../../../styles/billing.css';

interface PageProps {
  readonly params: Promise<{ readonly locale: string }>;
}

/** `/admin/settings/billing` — Settings → Subscription & billing. */
export default async function Page({ params }: PageProps): Promise<React.JSX.Element> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = createTranslator(locale);
  return (
    <SettingsShell locale={locale} section="billing">
      <SettingsHeading title={t('billing.title')} description={t('billing.description')} />
      <BillingSettings locale={locale} />
    </SettingsShell>
  );
}
