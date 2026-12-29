'use client';
import { useEffect, useState } from 'react';
import { createTranslator } from '@ufuq/i18n';
import { describeError } from '../settings/screen-states';
import type { Locale } from '@ufuq/i18n';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ApiError, fetchOne } from '../../lib/api-client';
import { publicCopy, publicPath } from '../../lib/public-content';
import { workspaceFor } from '../../lib/personal';
import {
  ACTIVITIES,
  activityById,
  ONBOARDING_KEY,
  readChoice,
} from '../../lib/business-activities';
import type { OnboardingChoice } from '../../lib/business-activities';
import { Button, Field, Input } from '../design-system';

export function PublicForm({
  locale,
  kind,
  employee = false,
  answers,
}: {
  readonly locale: Locale;
  readonly kind: 'contact' | 'register' | 'login' | 'forgot';
  readonly employee?: boolean;
  /**
   * Sign-up only: what the steps before the form already asked (the activity
   * and the staff size), sent as they are instead of being asked again.
   */
  readonly answers?: {
    readonly activity: string;
    readonly subtype: string | null;
    readonly employees: string;
  };
}): React.JSX.Element {
  const c = publicCopy[locale];
  const router = useRouter();
  const [started] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [fields, setFields] = useState<readonly string[]>([]);
  const [show, setShow] = useState(false);
  // Business sign-up: the activity chosen on the Business page (from the link,
  // else the onboarding state), or one picked here.
  const [choice, setChoice] = useState<OnboardingChoice | null>(null);
  const [picked, setPicked] = useState('');
  useEffect(() => {
    if (kind !== 'register') return;
    const fromLink = readChoice(new URLSearchParams(window.location.search));
    if (fromLink) {
      setChoice(fromLink);
      return;
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(ONBOARDING_KEY) ?? 'null') as Record<
        string,
        string
      > | null;
      if (saved) setChoice(readChoice(new URLSearchParams(saved)));
    } catch {
      // No saved choice.
    }
  }, [kind]);
  /**
   * Why a sign-in was refused. A 401 from `/auth/login` is never an expired
   * session — it is wrong credentials or an account state — so the message
   * names that, not "your session ended".
   */
  const loginFailure = (code: string): string => {
    const t = createTranslator(locale);
    switch (code) {
      case 'ACCOUNT_LOCKED':
        return t('error.account_locked');
      case 'ACCOUNT_NOT_ACTIVATED':
        return t('error.account_not_activated');
      case 'ACCOUNT_DEACTIVATED':
        return t('error.account_deactivated');
      case 'COMPANY_INACTIVE':
        return t('error.company_inactive');
      default:
        return c.credentials;
    }
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form));
    const body =
      kind === 'login'
        ? { email: values.email, password: values.password, rememberMe: values.remember === 'on' }
        : kind === 'forgot'
          ? { email: values.email }
          : { ...values, started_at: started };
    if (kind === 'register') {
      // An activity is optional; an empty choice is simply not sent.
      const b = body as Record<string, unknown>;
      if (!b.business_activity) delete b.business_activity;
      if (!b.business_subtype || b.business_activity !== 'medical') delete b.business_subtype;
    }
    setBusy(true);
    setError('');
    setPending(false);
    setFields([]);
    try {
      await fetchOne(
        kind === 'login'
          ? '/auth/login'
          : kind === 'forgot'
            ? '/auth/forgot-password'
            : `/public/${kind}`,
        { locale, method: 'POST', body },
      );
      if (kind === 'login') {
        const me = await fetchOne<{ role: { key: string } }>('/auth/me', { locale });
        router.push(workspaceFor(locale, me.role.key));
      } else {
        if (kind === 'register') {
          try {
            sessionStorage.removeItem(ONBOARDING_KEY);
          } catch {
            // Nothing saved.
          }
        }
        setDone(true);
      }
    } catch (e) {
      const api = e instanceof ApiError ? e : null;
      setFields(Object.keys(api?.fields ?? {}));
      const pendingCode =
        api?.code === 'ACCOUNT_PENDING_APPROVAL' || api?.code === 'ACCOUNT_REJECTED'
          ? api.code
          : null;
      setPending(pendingCode === 'ACCOUNT_PENDING_APPROVAL');
      setError(
        pendingCode === 'ACCOUNT_PENDING_APPROVAL'
          ? createTranslator(locale)('error.account_pending_approval')
          : pendingCode === 'ACCOUNT_REJECTED'
            ? createTranslator(locale)('error.account_rejected')
            : api?.status === 429
              ? c.rate
              : api?.status === 422
                ? c.invalid
                : api?.status === 409
                  ? c.conflict
                  : api?.status === 401
                    ? kind === 'login'
                      ? loginFailure(api.code)
                      : describeError(api, createTranslator(locale))
                    : c.error,
      );
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <div
        role="status"
        className={`public-success${kind === 'register' ? ' public-success--pending' : ''}`}
      >
        <p>{kind === 'register' ? c.registered : kind === 'forgot' ? c.resetSent : c.sent}</p>
        {kind === 'register' || kind === 'forgot' ? (
          <Link href={publicPath(locale, 'login')}>{c.login}</Link>
        ) : null}
      </div>
    );
  const input = (
    name: string,
    label: string,
    type = 'text',
    max = 200,
    min = 1,
  ): React.JSX.Element => (
    <Field
      label={label}
      required
      {...(name === 'password' && kind === 'register' ? { helper: c.passwordHelp } : {})}
      {...(fields.includes(name) ? { error: c.fieldInvalid } : {})}
    >
      <Input
        aria-invalid={fields.includes(name)}
        name={name}
        type={type}
        dir={['email', 'tel', 'password'].includes(type) ? 'ltr' : undefined}
        autoComplete={
          name === 'email'
            ? 'email'
            : name === 'password'
              ? kind === 'register'
                ? 'new-password'
                : 'current-password'
              : name === 'phone'
                ? 'tel'
                : name === 'company_name' || name === 'company'
                  ? 'organization'
                  : 'name'
        }
        required
        maxLength={max}
        minLength={min}
      />
    </Field>
  );
  return (
    <form
      className="public-form"
      onSubmit={(e) => {
        void submit(e);
      }}
    >
      <noscript>
        <p>{c.noJs}</p>
      </noscript>
      {error ? (
        <p tabIndex={-1} role="alert" className={pending ? 'public-pending' : undefined}>
          {error}
        </p>
      ) : null}
      <fieldset disabled={busy}>
        {kind === 'register' && answers ? (
          <>
            <input type="hidden" name="business_activity" value={answers.activity} />
            {answers.subtype ? (
              <input type="hidden" name="business_subtype" value={answers.subtype} />
            ) : null}
            <input type="hidden" name="employee_count_range" value={answers.employees} />
          </>
        ) : kind === 'register' ? (
          <ActivityField locale={locale} choice={choice} picked={picked} onPick={setPicked} />
        ) : null}
        {kind === 'contact' ? input('name', c.name) : null}
        {kind === 'register' ? input('admin_name', c.admin) : null}
        {kind === 'contact' || kind === 'register'
          ? input(kind === 'contact' ? 'company' : 'company_name', c.company)
          : null}
        {input('email', c.email, 'email', 255)}
        {kind === 'contact' || kind === 'register' ? input('phone', c.phone, 'tel', 40, 5) : null}
        {kind === 'register' && !answers ? (
          <label>
            {c.employees}
            <select
              name="employee_count_range"
              aria-invalid={fields.includes('employee_count_range')}
              required
              defaultValue=""
            >
              <option value="" disabled>
                —
              </option>
              {['1-10', '11-50', '51-200', '201+'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ) : null}
        {kind === 'register' || kind === 'login' ? (
          <>
            {input(
              'password',
              c.password,
              show ? 'text' : 'password',
              200,
              kind === 'register' ? 10 : 1,
            )}
            <button
              className="button button--secondary"
              type="button"
              aria-pressed={show}
              onClick={() => {
                setShow(!show);
              }}
            >
              {show ? c.hide : c.show}
            </button>
          </>
        ) : null}
        {kind === 'login' ? (
          <label className="public-check">
            <input type="checkbox" name="remember" />
            {c.remember}
          </label>
        ) : null}
        {kind === 'contact' ? (
          <>
            <label>
              {c.enquiry}
              <select name="enquiry_type" aria-invalid={fields.includes('enquiry_type')} required>
                {['pricing', 'product', 'support', 'other'].map((v, i) => (
                  <option key={v} value={v}>
                    {c.enquiryOptions[i]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {c.message}
              <textarea
                name="message"
                aria-invalid={fields.includes('message')}
                minLength={10}
                maxLength={5000}
                required
                rows={6}
              />
            </label>
          </>
        ) : null}
        {kind === 'contact' || kind === 'register' ? (
          <div className="public-honeypot" aria-hidden="true">
            <label>
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
        ) : null}
        <Button type="submit" size="lg" loading={busy}>
          {busy
            ? c.busy
            : kind === 'contact'
              ? c.submit
              : kind === 'register'
                ? c.register
                : kind === 'forgot'
                  ? c.resetSubmit
                  : c.login}
        </Button>
      </fieldset>
      {kind === 'login' ? (
        <div className="public-form__links">
          <Link href={`${publicPath(locale, 'login')}?reset=1`}>{c.forgot}</Link>
          {employee ? (
            <Link href={publicPath(locale, 'login')}>{c.employeeSwitch}</Link>
          ) : (
            <Link href={publicPath(locale, 'register')}>{c.noAccount}</Link>
          )}
        </div>
      ) : null}
    </form>
  );
}

/**
 * The business activity on the sign-up form: the one chosen on the Business
 * page (with a way back to change it), or an optional choice here.
 */
function ActivityField({
  locale,
  choice,
  picked,
  onPick,
}: {
  readonly locale: Locale;
  readonly choice: OnboardingChoice | null;
  readonly picked: string;
  readonly onPick: (value: string) => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  if (choice) {
    const config = activityById(choice.activity);
    return (
      <div className="public-activity">
        {config ? <img src={config.icon} alt="" width={54} height={39} /> : null}
        <span>
          <small>{t('activity.your_activity')}</small>
          <strong>
            {t(`activity.${choice.activity}.name`)}
            {choice.subtype ? ` — ${t(`activity.subtype.${choice.subtype}.name`)}` : ''}
          </strong>
        </span>
        <a href={`/${locale}/business#activities`}>{t('activity.change')}</a>
        <input type="hidden" name="business_activity" value={choice.activity} />
        {choice.subtype ? (
          <input type="hidden" name="business_subtype" value={choice.subtype} />
        ) : null}
      </div>
    );
  }
  const medical = activityById('medical');
  return (
    <>
      <label>
        {t('activity.your_activity_optional')}
        <select
          name="business_activity"
          value={picked}
          onChange={(event) => {
            onPick(event.target.value);
          }}
        >
          <option value="">—</option>
          {ACTIVITIES.map((a) => (
            <option key={a.id} value={a.id}>
              {t(`activity.${a.id}.name`)}
            </option>
          ))}
        </select>
      </label>
      {picked === 'medical' && medical?.subtypes ? (
        <label>
          {t('activity.medical.subtype_question')}
          <select name="business_subtype" defaultValue="" required>
            <option value="" disabled>
              —
            </option>
            {medical.subtypes.map((s) => (
              <option key={s} value={s}>
                {t(`activity.subtype.${s}.name`)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </>
  );
}
