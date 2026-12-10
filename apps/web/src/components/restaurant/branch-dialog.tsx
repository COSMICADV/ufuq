'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import { isMoney, saveBranch } from '../../lib/restaurant';
import type { Branch } from '../../lib/restaurant';
import { Button, Field, Input, Modal, Toggle } from '../design-system';

/** API field errors, translated for the form. */
export function translated(t: Translator, error: unknown): Readonly<Record<string, string>> {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(Object.entries(issueKeys(error)).map(([k, v]) => [k, t(v)]));
}

/** Add or edit a branch — used on the Branches page and wherever a first branch is missing. */
export function BranchDialog({
  locale,
  t,
  branch,
  onClose,
  onSaved,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly branch: Branch | null;
  readonly onClose: () => void;
  readonly onSaved: (value: Branch[]) => void;
}): React.JSX.Element {
  const [name, setName] = useState(branch?.name ?? '');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [phone, setPhone] = useState(branch?.phone ?? '');
  const [tax, setTax] = useState(branch?.tax_rate ?? '14.00');
  const [service, setService] = useState(branch?.service_rate ?? '0.00');
  const [archived, setArchived] = useState(branch?.archived ?? false);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!name.trim()) problems.name = t('validation.required');
    if (!isMoney(tax)) problems.tax_rate = t('validation.invalid');
    if (!isMoney(service)) problems.service_rate = t('validation.invalid');
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    try {
      onSaved(
        await saveBranch(locale, branch?.id ?? null, {
          name: name.trim(),
          address: address.trim() || null,
          phone: phone.trim() || null,
          tax_rate: tax.trim(),
          service_rate: service.trim(),
          ...(branch ? { archived } : {}),
        }),
      );
    } catch (error) {
      const mapped = translated(t, error);
      setErrors(Object.keys(mapped).length > 0 ? mapped : { form: t('restaurant.save_failed') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={branch ? t('restaurant.branches.edit') : t('restaurant.branches.add')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            {t('restaurant.save')}
          </Button>
        </>
      }
    >
      <div className="restaurant-form">
        <Field
          label={t('restaurant.branches.name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('restaurant.branches.name_hint')}
          />
        </Field>
        <Field label={t('restaurant.branches.address')}>
          <Input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        <Field label={t('restaurant.branches.phone')}>
          <Input
            value={phone}
            maxLength={40}
            dir="ltr"
            inputMode="tel"
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.branches.tax_rate')}
            helper={t('restaurant.branches.tax_help')}
            {...(errors.tax_rate ? { error: errors.tax_rate } : {})}
          >
            <Input
              value={tax}
              dir="ltr"
              inputMode="decimal"
              onChange={(e) => setTax(e.target.value)}
            />
          </Field>
          <Field
            label={t('restaurant.branches.service_rate')}
            helper={t('restaurant.branches.service_help')}
            {...(errors.service_rate ? { error: errors.service_rate } : {})}
          >
            <Input
              value={service}
              dir="ltr"
              inputMode="decimal"
              onChange={(e) => setService(e.target.value)}
            />
          </Field>
        </div>
        {branch ? (
          <Toggle
            label={t('restaurant.branches.archive')}
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
          />
        ) : null}
        {errors.archived ? (
          <p className="pos__failure">{t('restaurant.branches.archive_blocked')}</p>
        ) : null}
        {errors.form ? <p className="pos__failure">{errors.form}</p> : null}
      </div>
    </Modal>
  );
}
