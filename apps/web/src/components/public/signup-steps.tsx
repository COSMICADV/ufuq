'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createTranslator, resolveLocale, toBcp47 } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import {
  ACTIVITIES,
  activityById,
  ONBOARDING_KEY,
  readChoice,
} from '../../lib/business-activities';
import type { ActivityId } from '../../lib/business-activities';
import { publicPath } from '../../lib/public-content';
import { PublicForm } from './public-form';

/**
 * Business sign-up, one question a screen: the business, (for medical) the
 * kind of practice, the staff size, then the details. Each answer is one
 * click and moves on by itself; "Back" and the browser's back button return
 * to the step before, and each answer so far shows with a way to change it.
 */

type Step = 'activity' | 'subtype' | 'staff' | 'details';

/** The staff sizes the sign-up accepts, as the API names them. */
const STAFF = ['1-10', '11-50', '51-200', '201+'] as const;

interface Answers {
  readonly activity: ActivityId | null;
  readonly subtype: string | null;
  readonly employees: string | null;
}

const EMPTY: Answers = { activity: null, subtype: null, employees: null };

/** The step shown for a set of answers: the first one not yet answered. */
function firstOpen(a: Answers): Step {
  if (!a.activity) return 'activity';
  if (activityById(a.activity)?.subtypes && !a.subtype) return 'subtype';
  if (!a.employees) return 'staff';
  return 'details';
}

const ORDER: readonly Step[] = ['activity', 'subtype', 'staff', 'details'];

/**
 * The step in the address (`?step=`), if it can be shown with these answers:
 * one already reached, never one past the first unanswered question.
 */
function stepFrom(value: string | null, a: Answers): Step {
  const open = firstOpen(a);
  const asked = ORDER.find((s) => s === value);
  if (!asked) return open;
  if (asked === 'subtype' && !activityById(a.activity)?.subtypes) return open;
  return ORDER.indexOf(asked) <= ORDER.indexOf(open) ? asked : open;
}

/** The number in the progress line: the medical question shares step 1. */
const STEP_NUMBER: Record<Step, number> = { activity: 1, subtype: 1, staff: 2, details: 3 };

export function SignupSteps({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const number = new Intl.NumberFormat(toBcp47(resolveLocale(locale)));
  const [answers, setAnswers] = useState<Answers>(EMPTY);
  const params = useSearchParams();
  // The step lives in the address, so the browser's Back and the page's Back
  // both return one question.
  const step = stepFrom(params.get('step'), answers);

  // A business chosen on the Business page (in the link, else kept for this
  // visit) starts the steps after it.
  useEffect(() => {
    let start: Answers = EMPTY;
    const fromLink = readChoice(new URLSearchParams(window.location.search));
    if (fromLink) start = { ...EMPTY, ...fromLink };
    else {
      try {
        const saved = JSON.parse(sessionStorage.getItem(ONBOARDING_KEY) ?? 'null') as Record<
          string,
          string
        > | null;
        const choice = saved ? readChoice(new URLSearchParams(saved)) : null;
        if (choice) start = { ...EMPTY, ...choice };
      } catch {
        // Nothing kept.
      }
    }
    setAnswers(start);
    if (!new URLSearchParams(window.location.search).get('step'))
      window.history.replaceState(null, '', `?step=${firstOpen(start)}`);
  }, []);

  const go = useCallback((next: Step): void => {
    window.history.pushState(null, '', `?step=${next}`);
    window.scrollTo({ top: 0 });
  }, []);

  const keep = (a: Answers): void => {
    try {
      if (a.activity)
        sessionStorage.setItem(
          ONBOARDING_KEY,
          JSON.stringify({ activity: a.activity, ...(a.subtype ? { subtype: a.subtype } : {}) }),
        );
    } catch {
      // Storage is off; the answers still hold on this page.
    }
  };

  const answer = (patch: Partial<Answers>): void => {
    const next = { ...answers, ...patch };
    setAnswers(next);
    keep(next);
    go(firstOpen(next));
  };

  const range = (value: string): string => {
    if (value.endsWith('+')) return t('signup.staff_more', { count: number.format(200) });
    const [from, to] = value.split('-').map(Number);
    return `${number.format(from ?? 0)} – ${number.format(to ?? 0)}`;
  };

  const config = activityById(answers.activity);
  const tags: { label: string; to: Step }[] = [];
  if (step === 'staff' || step === 'details') {
    if (config)
      tags.push({
        label:
          t(`activity.${config.id}.name`) +
          (answers.subtype ? ` · ${t(`activity.subtype.${answers.subtype}.name`)}` : ''),
        to: 'activity',
      });
  }
  if (step === 'details' && answers.employees)
    tags.push({ label: t('signup.staff_tag', { range: range(answers.employees) }), to: 'staff' });

  const n = STEP_NUMBER[step];
  const title =
    step === 'activity'
      ? t('signup.activity_question')
      : step === 'subtype'
        ? t('activity.medical.subtype_question')
        : step === 'staff'
          ? t('signup.staff_question')
          : t('signup.details_question');

  return (
    <div className="signup">
      <div className="signup__bar">
        {step === 'activity' ? (
          <Link className="signup__back" href={publicPath(locale, 'home')}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9 5 7 7-7 7" />
            </svg>
            {t('signup.back')}
          </Link>
        ) : (
          <button
            type="button"
            className="signup__back"
            onClick={() => {
              window.history.back();
            }}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9 5 7 7-7 7" />
            </svg>
            {t('signup.back')}
          </button>
        )}
        <p className="signup__progress">
          <span>{t('signup.step', { step: number.format(n), total: number.format(3) })}</span>
          <span className="signup__dots" aria-hidden="true">
            {[1, 2, 3].map((i) => (
              <i key={i} className={i < n ? 'is-done' : i === n ? 'is-now' : undefined} />
            ))}
          </span>
        </p>
      </div>

      <h1 className="signup__title" tabIndex={-1}>
        {title}
      </h1>
      {step === 'activity' ? <p className="signup__hint">{t('signup.activity_hint')}</p> : null}

      {tags.length > 0 ? (
        <ul className="signup__tags">
          {tags.map((tag) => (
            <li key={tag.to}>
              {tag.label}
              <button
                type="button"
                onClick={() => {
                  go(tag.to);
                }}
              >
                {t('signup.change')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {step === 'activity' ? (
        <div className="signup__grid signup__grid--activities">
          {ACTIVITIES.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`signup__choice${answers.activity === a.id ? ' is-picked' : ''}`}
              onClick={() => {
                answer({ activity: a.id, subtype: null });
              }}
            >
              <img src={a.icon} alt="" width={104} height={76} decoding="async" />
              <span>
                <strong>{t(`activity.${a.id}.name`)}</strong>
                <small>{t(`activity.${a.id}.tagline`)}</small>
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {step === 'subtype' && config?.subtypes ? (
        <div className="signup__grid signup__grid--two">
          {config.subtypes.map((s) => (
            <button
              key={s}
              type="button"
              className={`signup__choice signup__choice--tall${answers.subtype === s ? ' is-picked' : ''}`}
              onClick={() => {
                answer({ subtype: s });
              }}
            >
              <span>
                <strong>{t(`activity.subtype.${s}.name`)}</strong>
                <small>{t(`activity.subtype.${s}.description`)}</small>
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {step === 'staff' ? (
        <div className="signup__grid signup__grid--staff">
          {STAFF.map((value, i) => (
            <button
              key={value}
              type="button"
              className={`signup__choice signup__choice--tall${answers.employees === value ? ' is-picked' : ''}`}
              onClick={() => {
                answer({ employees: value });
              }}
            >
              <span className="signup__people" aria-hidden="true">
                {Array.from({ length: i + 1 }, (_, k) => (
                  <svg key={k} viewBox="0 0 30 34" fill="none">
                    <circle cx="15" cy="10" r="7" />
                    <path d="M3 32c0-7 5.4-11 12-11s12 4 12 11" />
                  </svg>
                ))}
              </span>
              <strong className="signup__count">{range(value)}</strong>
              <small>{t('signup.staff_unit')}</small>
            </button>
          ))}
        </div>
      ) : null}

      {step === 'details' && answers.activity && answers.employees ? (
        <section className="public-form-panel signup__form">
          <PublicForm
            locale={locale}
            kind="register"
            answers={{
              activity: answers.activity,
              subtype: answers.subtype,
              employees: answers.employees,
            }}
          />
        </section>
      ) : null}

      <p className="signup__login">
        {t('signup.have_account')}{' '}
        <Link href={publicPath(locale, 'login')}>{t('signup.login')}</Link>
      </p>
    </div>
  );
}
