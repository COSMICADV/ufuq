'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useState } from 'react';

import { ApiError } from '../../lib/api-client';
import { addRegular, loadStampCard, regularByPhone, stampText } from '../../lib/regulars';
import type { Regular, StampCard } from '../../lib/regulars';
import { Button, Field, Input, Select } from '../design-system';

export interface ChosenRegular {
  readonly customer: Regular;
  /** Null when the cafe has no stamp card, or it could not be read. */
  readonly card: StampCard | null;
}

/**
 * The till's regular customer (the cafe, phase 3): found by phone, or added
 * on the spot; their stamps; and, on a full card, which line is free.
 */
export function RegularBox({
  locale,
  t,
  regular,
  onChange,
  freeChoices,
  freeKey,
  onFree,
  earns,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly regular: ChosenRegular | null;
  readonly onChange: (regular: ChosenRegular | null) => void;
  /** Cart lines on the card: [key, label]. */
  readonly freeChoices: readonly (readonly [string, string])[];
  readonly freeKey: string | null;
  readonly onFree: (key: string | null) => void;
  /** Stamps this order will earn once paid. */
  readonly earns: number;
}): React.JSX.Element {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = async (customer: Regular): Promise<void> => {
    const card = await loadStampCard(locale, customer.id).catch(() => null);
    onChange({ customer, card });
    setPhone('');
    setName('');
    setMissing(false);
  };

  const find = async (): Promise<void> => {
    if (!phone.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      await choose(await regularByPhone(locale, phone.trim()));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) setMissing(true);
      else if (error instanceof ApiError && error.status === 422)
        setProblem(t('restaurant.regulars.bad_phone'));
      else setProblem(t('restaurant.regulars.failed'));
    } finally {
      setBusy(false);
    }
  };

  const add = async (): Promise<void> => {
    if (!name.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      await choose(await addRegular(locale, { phone: phone.trim(), name: name.trim() }));
    } catch {
      setProblem(t('restaurant.regulars.failed'));
    } finally {
      setBusy(false);
    }
  };

  if (regular) {
    const card = regular.card;
    return (
      <section className="pos-regular" aria-label={t('restaurant.regulars.title')}>
        <div className="pos-regular__who">
          <strong>{regular.customer.name}</strong>
          <small dir="ltr">{regular.customer.phone}</small>
          <button type="button" className="pos-regular__remove" onClick={() => onChange(null)}>
            {t('restaurant.regulars.remove')}
          </button>
        </div>
        {card && card.needed !== null ? (
          <p className="pos-regular__stamps">
            <span>{t('restaurant.regulars.stamps', { count: stampText(card) })}</span>
            {earns > 0 ? (
              <small>{t('restaurant.regulars.earns', { count: String(earns) })}</small>
            ) : null}
          </p>
        ) : null}
        {card?.full ? (
          freeChoices.length > 0 ? (
            <Field label={t('restaurant.regulars.free_item')}>
              <Select value={freeKey ?? ''} onChange={(e) => onFree(e.target.value || null)}>
                <option value="">{t('restaurant.regulars.not_now')}</option>
                {freeChoices.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <p className="pos-regular__hint">{t('restaurant.regulars.full_hint')}</p>
          )
        ) : null}
      </section>
    );
  }

  return (
    <section className="pos-regular" aria-label={t('restaurant.regulars.title')}>
      <div className="pos-regular__find">
        <Field label={t('restaurant.regulars.phone')}>
          <Input
            value={phone}
            maxLength={40}
            inputMode="tel"
            dir="ltr"
            autoComplete="off"
            onChange={(e) => {
              setPhone(e.target.value);
              setMissing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void find();
              }
            }}
          />
        </Field>
        <Button variant="secondary" onClick={() => void find()} disabled={busy || !phone.trim()}>
          {t('restaurant.regulars.find')}
        </Button>
      </div>
      {missing ? (
        <div className="pos-regular__find">
          <Field label={t('restaurant.regulars.new_name')}>
            <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button onClick={() => void add()} disabled={busy || !name.trim()}>
            {t('restaurant.regulars.add')}
          </Button>
        </div>
      ) : null}
      {missing ? <p className="pos-regular__hint">{t('restaurant.regulars.not_found')}</p> : null}
      {problem ? (
        <p className="pos-regular__hint" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
