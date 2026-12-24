'use client';

import Link from 'next/link';
import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useEffect, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import { joinGym, keepPending } from '../../lib/gym';
import { personalHref, personalStart } from '../../lib/personal';

type State =
  | { readonly step: 'working' }
  | { readonly step: 'joined'; readonly gym: string }
  | { readonly step: 'sign_in' }
  | { readonly step: 'failed'; readonly problem: string };

/**
 * `/{locale}/join/gym/{token}` — a gym's invite. Signed in, the person joins at
 * once. Not signed in, the link is kept on this device and they sign in or make
 * a free Personal account; their Gym section then takes it up.
 */
export function JoinGym({
  locale,
  token,
}: {
  readonly locale: Locale;
  readonly token: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [state, setState] = useState<State>({ step: 'working' });
  useEffect(() => {
    joinGym(locale, token).then(
      (gym) => setState({ step: 'joined', gym: gym.name }),
      (error: unknown) => {
        if (error instanceof ApiError && error.status === 401) {
          keepPending(token);
          setState({ step: 'sign_in' });
          return;
        }
        const key = error instanceof ApiError ? issueKeys(error).token : undefined;
        setState({ step: 'failed', problem: key ? t(`gym.join.problem_${key}`) : t('gym.failed') });
      },
    );
  }, [locale, token, t]);

  return (
    <section className="card auth-card gym-join">
      <div className="card__body">
        <h1>{t('gym.join.title')}</h1>
        {state.step === 'working' ? (
          <p aria-busy="true">{t('gym.loading')}</p>
        ) : state.step === 'joined' ? (
          <>
            <p role="status" className="gym-ok">
              {t('gym.join.done', { gym: state.gym })}
            </p>
            <Link className="button button--primary button--md" href={personalHref(locale, 'gym')}>
              {t('gym.join.open')}
            </Link>
          </>
        ) : state.step === 'sign_in' ? (
          <>
            <p>{t('gym.join.sign_in_help')}</p>
            <div className="gym-join__actions">
              <Link className="button button--primary button--md" href={personalStart(locale)}>
                {t('gym.join.create')}
              </Link>
              <Link className="button button--secondary button--md" href={`/${locale}/login`}>
                {t('gym.join.sign_in')}
              </Link>
            </div>
          </>
        ) : (
          <p role="alert" className="store-failure">
            {state.problem}
          </p>
        )}
      </div>
    </section>
  );
}
