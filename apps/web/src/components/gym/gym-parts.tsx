'use client';

import { createTranslator, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback } from 'react';
import type { ReactNode } from 'react';

import { loadGymMe, standingTone } from '../../lib/gym';
import type { GymAction, GymMe, Membership } from '../../lib/gym';
import { Badge, EmptyState } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';
import { StorePage } from '../supermarket/supermarket-parts';

export type Surface = 'admin' | 'app';

export function gymMoney(amount: string, me: GymMe, locale: Locale): string {
  return formatMoney(amount, me.currency, { locale, showDecimals: true });
}

/** "12 Jan 2027" for a calendar day. */
export function dateText(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** A membership in one line: plan, until when, visits left, and where it stands. */
export function MembershipLine({
  t,
  locale,
  membership,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly membership: Membership;
}): React.JSX.Element {
  return (
    <span className="gym-membership">
      <strong>{membership.plan_name}</strong>
      <span>
        {t('gym.membership.until', { date: dateText(membership.ends_on, locale) })}
        {membership.visits_left !== null
          ? ` · ${t('gym.membership.visits_left', { count: String(membership.visits_left) })}`
          : ''}
      </span>
      <Badge tone={standingTone(membership.standing)}>
        {t(`gym.standing.${membership.standing}`)}
      </Badge>
    </span>
  );
}

/**
 * Loads GET /gym/me: the gym's screens open only for a gym, and each only
 * for someone who may (any one of `need`).
 */
export function GymGate({
  locale,
  title,
  description,
  need,
  action,
  children,
}: {
  readonly locale: Locale;
  readonly title: string;
  readonly description?: string;
  readonly need: GymAction | readonly GymAction[];
  readonly action?: ReactNode;
  readonly children: (me: GymMe, t: Translator) => ReactNode;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadGymMe(locale, signal), [locale]);
  const me = useResource(load);
  const frame = (body: ReactNode): React.JSX.Element => (
    <StorePage
      t={t}
      title={title}
      {...(description !== undefined ? { description } : {})}
      {...(action !== undefined ? { action } : {})}
    >
      <div className="gym">{body}</div>
    </StorePage>
  );
  if (me.state.status === 'loading') return frame(<LoadingState t={t} rows={6} />);
  if (me.state.status === 'error')
    return frame(<ErrorState t={t} error={me.state.error} onRetry={me.reload} />);
  const value = me.state.value;
  const needs = typeof need === 'string' ? [need] : need;
  const reason = !value.enabled
    ? 'disabled'
    : needs.some((a) => value.actions.includes(a))
      ? null
      : 'forbidden';
  if (reason)
    return frame(
      <EmptyState
        title={t(`gym.unavailable.${reason}_title`)}
        description={t(`gym.unavailable.${reason}_help`)}
        action={null}
      />,
    );
  return frame(children(value, t));
}
