'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { loadSession } from './employees/use-session';
import { personalBase } from '../lib/personal';
import { publicPath } from '../lib/public-content';

/** Opens the installed app on the person's own side (see app/[locale]/open). */
export function OpenApp({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const router = useRouter();
  const t = createTranslator(locale);
  useEffect(() => {
    const controller = new AbortController();
    loadSession(locale, controller.signal).then(
      (session) => {
        if (session.roleKey === 'personal') router.replace(personalBase(locale));
        else if (session.roleKey === 'employee') router.replace(`/${locale}/app`);
        else router.replace(`/${locale}/admin`);
      },
      () => {
        if (!controller.signal.aborted) router.replace(publicPath(locale, 'login'));
      },
    );
    return () => {
      controller.abort();
    };
  }, [locale, router]);
  return (
    <main className="open-app" aria-busy="true">
      <img src="/icons/icon-192.png" alt="" width={72} height={72} />
      <p>{t('phone.opening')}</p>
    </main>
  );
}
