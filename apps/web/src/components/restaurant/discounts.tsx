'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { loadCafeSettings, saveCafeSettings } from '../../lib/cafe';
import { isMoney, loadReasons, setApprovalPin, toMinor } from '../../lib/restaurant';
import type { Reason, RestaurantMe } from '../../lib/restaurant';
import { Button, Field, Input, Select, Toggle } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';
import { PinDialog } from '../supermarket/till';

/** The till: why a discount is given, from the owner's list or written down. */
export function DiscountReason({
  t,
  locale,
  reasonId,
  note,
  error,
  onReason,
  onNote,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly reasonId: string;
  readonly note: string;
  readonly error?: string;
  readonly onReason: (id: string) => void;
  readonly onNote: (note: string) => void;
}): React.JSX.Element {
  const [reasons, setReasons] = useState<readonly Reason[]>([]);
  useEffect(() => {
    loadReasons(locale, 'discount').then(
      (list) => {
        setReasons(list);
        if (list[0]) onReason(list[0].id);
      },
      () => undefined,
    );
    // Read once, when the cashier starts a discount.
  }, [locale]);
  return (
    <div className="pos__discount-why">
      {reasons.length > 0 ? (
        <Field label={t('restaurant.discount.reason')}>
          <Select value={reasonId} onChange={(e) => onReason(e.target.value)}>
            {reasons.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
            <option value="">{t('restaurant.pay.other_reason')}</option>
          </Select>
        </Field>
      ) : null}
      <Field
        label={t(reasonId ? 'restaurant.pay.note_optional' : 'restaurant.discount.reason')}
        required={!reasonId}
        {...(error ? { error } : {})}
      >
        <Input maxLength={200} value={note} onChange={(e) => onNote(e.target.value)} />
      </Field>
    </div>
  );
}

/** A supervisor or the owner sets the PIN they approve with. */
export function ApprovalPinButton({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [has, setHas] = useState(me.has_pin ?? false);
  return (
    <>
      <button type="button" className="restaurant-chip" onClick={() => setOpen(true)}>
        {t(has ? 'supermarket.pin.change' : 'supermarket.pin.set')}
      </button>
      {open ? (
        <PinDialog
          t={t}
          locale={locale}
          help={t('restaurant.discount.pin_help')}
          save={setApprovalPin}
          onClose={() => setOpen(false)}
          onDone={() => {
            setHas(true);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** The owner: how much a cashier may take off alone. */
export function DiscountLimitPanel({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadCafeSettings(locale, signal), [locale]);
  const settings = useResource(load);
  const saved =
    settings.state.status === 'ready' ? (settings.state.value.discount_limit ?? null) : null;
  const [percent, setPercent] = useState('10');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (saved !== null) setPercent(saved.replace(/\.?0+$/, '') || '0');
  }, [saved]);
  const valid = isMoney(percent.trim()) && toMinor(percent.trim()) <= 10_000n;
  const save = async (limit: string | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      settings.replace(await saveCafeSettings(locale, { discount_limit: limit }));
    } catch {
      setProblem(t('restaurant.save_failed'));
    }
    setBusy(false);
  };
  return (
    <section className="payments-panel">
      <h2>{t('restaurant.discount.limit_title')}</h2>
      <p className="medical-muted">{t('restaurant.discount.limit_help')}</p>
      {settings.state.status === 'loading' ? (
        <LoadingState t={t} rows={2} />
      ) : settings.state.status === 'error' ? (
        <ErrorState t={t} error={settings.state.error} onRetry={settings.reload} />
      ) : (
        <>
          <Toggle
            label={t('restaurant.discount.limit_on')}
            checked={saved !== null}
            disabled={busy}
            onChange={(e) => void save(e.target.checked ? (valid ? percent.trim() : '10') : null)}
          />
          {saved !== null ? (
            <div className="payments-add">
              <Field
                label={t('restaurant.discount.limit_percent')}
                {...(valid ? {} : { error: t('validation.invalid') })}
              >
                <Input
                  dir="ltr"
                  inputMode="decimal"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                />
              </Field>
              <Button loading={busy} disabled={!valid} onClick={() => void save(percent.trim())}>
                {t('restaurant.save')}
              </Button>
            </div>
          ) : null}
          <p className="medical-muted">{t('restaurant.discount.who_approves')}</p>
          <div>
            <ApprovalPinButton t={t} locale={locale} me={me} />
          </div>
        </>
      )}
      {problem ? <p className="pos__failure">{problem}</p> : null}
    </section>
  );
}
