'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import { loadDeliveryApps, loadZones, saveDeliveryApp, saveZone } from '../../lib/growth';
import type { DeliveryApp, DeliveryZone } from '../../lib/growth';
import { isMoney, toMinor } from '../../lib/restaurant';
import type { RestaurantMe } from '../../lib/restaurant';
import { Button, Field, Input } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { money } from './restaurant-parts';

/** The owner, on the delivery screen: a branch's areas with their fees, and the delivery apps. */
export function DeliverySetup({
  t,
  locale,
  me,
  branchId,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
}): React.JSX.Element {
  return (
    <div className="payments-page">
      <Zones key={branchId} t={t} locale={locale} me={me} branchId={branchId} />
      <Apps t={t} locale={locale} />
    </div>
  );
}

function saveProblem(t: Translator, error: unknown): string {
  return error instanceof ApiError && error.fields.name?.includes('already_taken')
    ? t('restaurant.payments.name_taken')
    : t('restaurant.save_failed');
}

function Zones({
  t,
  locale,
  me,
  branchId,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadZones(locale, branchId, signal),
    [locale, branchId],
  );
  const list = useResource(load);
  const [editing, setEditing] = useState<DeliveryZone | null>(null);
  const [form, setForm] = useState({ name: '', fee: '', min: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const edit = (zone: DeliveryZone | null): void => {
    setEditing(zone);
    setForm(
      zone
        ? { name: zone.name, fee: zone.fee, min: zone.min_order }
        : { name: '', fee: '', min: '' },
    );
    setProblem(null);
  };
  const save = async (zone: DeliveryZone | null, archived = false): Promise<void> => {
    const input = archived && zone ? { name: zone.name, fee: zone.fee, min: zone.min_order } : form;
    if (!input.name.trim() || !isMoney(input.fee) || (input.min.trim() && !isMoney(input.min))) {
      setProblem(t('restaurant.growth.zone_check'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      list.replace(
        await saveZone(locale, zone?.id ?? null, {
          ...(zone ? {} : { branch_id: branchId }),
          name: input.name.trim(),
          fee: input.fee.trim(),
          min_order: input.min.trim() || '0',
          ...(archived ? { archived } : {}),
        }),
      );
      edit(null);
    } catch (error) {
      setProblem(saveProblem(t, error));
    }
    setBusy(false);
  };
  return (
    <section className="payments-panel">
      <h2>{t('restaurant.growth.zones')}</h2>
      <p className="medical-muted">{t('restaurant.growth.zones_help')}</p>
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={2} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : (
        <ul className="payments-list">
          {list.state.value.length === 0 ? (
            <li className="medical-muted">{t('restaurant.growth.no_zones')}</li>
          ) : null}
          {list.state.value.map((zone) => (
            <li key={zone.id}>
              <span>
                <strong>{zone.name}</strong>
                <small className="growth-sub">
                  {money(zone.fee, me, locale)}
                  {toMinor(zone.min_order) > 0n
                    ? ` · ${t('restaurant.growth.zone_min', { amount: money(zone.min_order, me, locale) })}`
                    : ''}
                </small>
              </span>
              <span className="pos__toolbar">
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit(zone)}>
                  {t('restaurant.edit')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void save(zone, true)}
                >
                  {t('restaurant.growth.remove')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="payments-add">
        <Field label={t('restaurant.growth.zone_name')}>
          <Input
            value={form.name}
            maxLength={80}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={t('restaurant.delivery.fee')}>
          <Input
            value={form.fee}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setForm({ ...form, fee: e.target.value })}
          />
        </Field>
        <Field label={t('restaurant.growth.zone_min_label')}>
          <Input
            value={form.min}
            inputMode="decimal"
            dir="ltr"
            placeholder="0.00"
            onChange={(e) => setForm({ ...form, min: e.target.value })}
          />
        </Field>
        <div className="pos__toolbar">
          <Button loading={busy} onClick={() => void save(editing)}>
            {t(editing ? 'restaurant.save' : 'restaurant.payments.add')}
          </Button>
          {editing ? (
            <Button variant="ghost" onClick={() => edit(null)}>
              {t('restaurant.cancel')}
            </Button>
          ) : null}
        </div>
      </div>
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

function Apps({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadDeliveryApps(locale, signal), [locale]);
  const list = useResource(load);
  const [editing, setEditing] = useState<DeliveryApp | null>(null);
  const [name, setName] = useState('');
  const [commission, setCommission] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const edit = (app: DeliveryApp | null): void => {
    setEditing(app);
    setName(app?.name ?? '');
    setCommission(app?.commission ?? '');
    setProblem(null);
  };
  const save = async (app: DeliveryApp | null, archived = false): Promise<void> => {
    const rate = (archived ? (app?.commission ?? '0') : commission).trim() || '0';
    const called = (archived ? (app?.name ?? '') : name).trim();
    if (!called || !isMoney(rate) || toMinor(rate) > 10_000n) {
      setProblem(t('restaurant.growth.app_check'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      list.replace(
        await saveDeliveryApp(locale, app?.id ?? null, {
          name: called,
          commission: rate,
          ...(archived ? { archived } : {}),
        }),
      );
      edit(null);
    } catch (error) {
      setProblem(saveProblem(t, error));
    }
    setBusy(false);
  };
  return (
    <section className="payments-panel">
      <h2>{t('restaurant.growth.apps')}</h2>
      <p className="medical-muted">{t('restaurant.growth.apps_help')}</p>
      {list.state.status === 'loading' ? (
        <LoadingState t={t} rows={2} />
      ) : list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : (
        <ul className="payments-list">
          {list.state.value.length === 0 ? (
            <li className="medical-muted">{t('restaurant.growth.no_apps')}</li>
          ) : null}
          {list.state.value.map((app) => (
            <li key={app.id}>
              <span>
                <strong>{app.name}</strong>
                <small className="growth-sub">
                  {t('restaurant.growth.app_keeps', { percent: app.commission ?? '0' })}
                </small>
              </span>
              <span className="pos__toolbar">
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit(app)}>
                  {t('restaurant.edit')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void save(app, true)}
                >
                  {t('restaurant.growth.remove')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="payments-add">
        <Field label={t('restaurant.growth.app_name')}>
          <Input
            value={name}
            maxLength={60}
            placeholder="Talabat"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('restaurant.growth.commission')}>
          <Input
            value={commission}
            inputMode="decimal"
            dir="ltr"
            placeholder="20"
            onChange={(e) => setCommission(e.target.value)}
          />
        </Field>
        <div className="pos__toolbar">
          <Button loading={busy} onClick={() => void save(editing)}>
            {t(editing ? 'restaurant.save' : 'restaurant.payments.add')}
          </Button>
          {editing ? (
            <Button variant="ghost" onClick={() => edit(null)}>
              {t('restaurant.cancel')}
            </Button>
          ) : null}
        </div>
      </div>
      {problem ? (
        <p className="pos__failure" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
