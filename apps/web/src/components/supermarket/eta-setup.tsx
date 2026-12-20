'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import { etaTone, loadEta, loadEtaReceipts, retryEta, saveEta, savePos } from '../../lib/eta';
import type { EtaPos, EtaSettings, EtaStatus } from '../../lib/eta';
import type { SupermarketMe } from '../../lib/supermarket';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Toggle,
} from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { problemText, when } from './supermarket-parts';

const STATUSES: readonly EtaStatus[] = ['queued', 'submitted', 'valid', 'invalid', 'failed'];

/** Setup → E-receipts: the tax authority account, each branch's till, and what was sent. */
export function EtaSetup({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadEta(locale, signal), [locale]);
  const settings = useResource(load);
  if (settings.state.status === 'loading') return <LoadingState t={t} rows={6} />;
  if (settings.state.status === 'error')
    return <ErrorState t={t} error={settings.state.error} onRetry={settings.reload} />;
  const value = settings.state.value;
  return (
    <>
      <Account t={t} locale={locale} settings={value} onSaved={settings.replace} />
      <Tills t={t} locale={locale} settings={value} onSaved={settings.replace} />
      <Receipts t={t} me={me} locale={locale} settings={value} onChange={settings.replace} />
    </>
  );
}

function Account({
  t,
  locale,
  settings,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly settings: EtaSettings;
  readonly onSaved: (next: EtaSettings) => void;
}): React.JSX.Element {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [environment, setEnvironment] = useState(settings.environment);
  const [rin, setRin] = useState(settings.rin ?? '');
  const [tradeName, setTradeName] = useState(settings.trade_name ?? '');
  const [activity, setActivity] = useState(settings.activity_code ?? '');
  const [itemType, setItemType] = useState(settings.item_type);
  const [itemCode, setItemCode] = useState(settings.default_item_code ?? '');
  const [clientId, setClientId] = useState(settings.client_id ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await saveEta(locale, {
        enabled,
        environment,
        rin: rin.trim() || null,
        trade_name: tradeName.trim() || null,
        activity_code: activity.trim() || null,
        item_type: itemType,
        default_item_code: itemCode.trim() || null,
        client_id: clientId.trim() || null,
        ...(secret ? { client_secret: secret } : {}),
      });
      setSecret('');
      setSaved(true);
      onSaved(next);
    } catch (failure) {
      setError(problemText(t, failure, locale));
    }
    setBusy(false);
  };
  return (
    <section className="store-card">
      <h2>{t('supermarket.eta.account')}</h2>
      <p className="store-muted">{t('supermarket.eta.account_help')}</p>
      <div className="store-form">
        <Toggle
          checked={enabled}
          label={t('supermarket.eta.enabled')}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <Field
          label={t('supermarket.eta.environment')}
          helper={t('supermarket.eta.environment_help')}
        >
          <Select
            value={environment}
            onChange={(e) => setEnvironment(e.target.value as EtaSettings['environment'])}
          >
            <option value="preprod">{t('supermarket.eta.preprod')}</option>
            <option value="production">{t('supermarket.eta.production')}</option>
          </Select>
        </Field>
        <div className="store-row">
          <Field label={t('supermarket.eta.rin')}>
            <Input
              value={rin}
              dir="ltr"
              inputMode="numeric"
              onChange={(e) => setRin(e.target.value)}
            />
          </Field>
          <Field label={t('supermarket.eta.trade_name')}>
            <Input value={tradeName} onChange={(e) => setTradeName(e.target.value)} />
          </Field>
          <Field label={t('supermarket.eta.activity_code')}>
            <Input
              value={activity}
              dir="ltr"
              inputMode="numeric"
              onChange={(e) => setActivity(e.target.value)}
            />
          </Field>
        </div>
        <div className="store-row">
          <Field label={t('supermarket.eta.item_type')}>
            <Select
              value={itemType}
              onChange={(e) => setItemType(e.target.value as EtaSettings['item_type'])}
            >
              <option value="EGS">EGS</option>
              <option value="GS1">GS1</option>
            </Select>
          </Field>
          <Field
            label={t('supermarket.eta.item_code')}
            helper={t('supermarket.eta.item_code_help')}
          >
            <Input value={itemCode} dir="ltr" onChange={(e) => setItemCode(e.target.value)} />
          </Field>
        </div>
        <div className="store-row">
          <Field label={t('supermarket.eta.client_id')}>
            <Input
              value={clientId}
              dir="ltr"
              autoComplete="off"
              onChange={(e) => setClientId(e.target.value)}
            />
          </Field>
          <Field
            label={t('supermarket.eta.client_secret')}
            helper={
              settings.has_secret
                ? t('supermarket.eta.secret_kept')
                : t('supermarket.eta.secret_none')
            }
          >
            <Input
              type="password"
              value={secret}
              dir="ltr"
              autoComplete="new-password"
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
        </div>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
        {saved ? (
          <p className="store-ok" role="status">
            {t('supermarket.eta.saved')}
          </p>
        ) : null}
        <div>
          <Button loading={busy} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </div>
      </div>
    </section>
  );
}

function Tills({
  t,
  locale,
  settings,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly settings: EtaSettings;
  readonly onSaved: (next: EtaSettings) => void;
}): React.JSX.Element {
  const [editing, setEditing] = useState<EtaPos | null>(null);
  return (
    <section className="store-card">
      <h2>{t('supermarket.eta.tills')}</h2>
      <p className="store-muted">{t('supermarket.eta.tills_help')}</p>
      <DataTable
        headers={[
          t('supermarket.eta.branch'),
          t('supermarket.eta.serial'),
          t('supermarket.eta.ready'),
          '',
        ]}
        rows={settings.pos.map((p) => [
          <Cell key="b" label={t('supermarket.eta.branch')}>
            {p.branch_name}
          </Cell>,
          <Cell key="s" label={t('supermarket.eta.serial')}>
            <span dir="ltr">{p.device_serial ?? '—'}</span>
          </Cell>,
          <Cell key="r" label={t('supermarket.eta.ready')}>
            <Badge tone={p.configured && p.has_key ? 'success' : 'warning'}>
              {p.configured && p.has_key
                ? t('supermarket.eta.is_ready')
                : t('supermarket.eta.not_ready')}
            </Badge>
          </Cell>,
          <Button key="e" variant="secondary" size="sm" onClick={() => setEditing(p)}>
            {t('supermarket.edit')}
          </Button>,
        ])}
      />
      {editing ? (
        <PosDialog
          t={t}
          locale={locale}
          pos={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setEditing(null);
            onSaved(next);
          }}
        />
      ) : null}
    </section>
  );
}

function PosDialog({
  t,
  locale,
  pos,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly pos: EtaPos;
  readonly onClose: () => void;
  readonly onSaved: (next: EtaSettings) => void;
}): React.JSX.Element {
  const [branchCode, setBranchCode] = useState(pos.branch_code ?? '0');
  const [governate, setGovernate] = useState(pos.governate ?? '');
  const [city, setCity] = useState(pos.region_city ?? '');
  const [street, setStreet] = useState(pos.street ?? '');
  const [building, setBuilding] = useState(pos.building_number ?? '');
  const [serial, setSerial] = useState(pos.device_serial ?? '');
  const [osVersion, setOsVersion] = useState(pos.os_version ?? '');
  const [model, setModel] = useState(pos.model_framework ?? '');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filled = [branchCode, governate, city, street, building, serial].every(
    (v) => v.trim() !== '',
  );
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await savePos(locale, pos.branch_id, {
          branch_code: branchCode.trim(),
          governate: governate.trim(),
          region_city: city.trim(),
          street: street.trim(),
          building_number: building.trim(),
          device_serial: serial.trim(),
          ...(osVersion.trim() ? { os_version: osVersion.trim() } : {}),
          ...(model.trim() ? { model_framework: model.trim() } : {}),
          ...(key ? { pre_shared_key: key } : {}),
        }),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={pos.branch_name}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!filled} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <div className="store-row">
          <Field
            label={t('supermarket.eta.branch_code')}
            helper={t('supermarket.eta.branch_code_help')}
          >
            <Input value={branchCode} dir="ltr" onChange={(e) => setBranchCode(e.target.value)} />
          </Field>
          <Field label={t('supermarket.eta.governate')}>
            <Input value={governate} onChange={(e) => setGovernate(e.target.value)} />
          </Field>
        </div>
        <div className="store-row">
          <Field label={t('supermarket.eta.city')}>
            <Input value={city} onChange={(e) => setCity(e.target.value)} />
          </Field>
          <Field label={t('supermarket.eta.street')}>
            <Input value={street} onChange={(e) => setStreet(e.target.value)} />
          </Field>
          <Field label={t('supermarket.eta.building')}>
            <Input value={building} dir="ltr" onChange={(e) => setBuilding(e.target.value)} />
          </Field>
        </div>
        <Field label={t('supermarket.eta.serial')} helper={t('supermarket.eta.serial_help')}>
          <Input value={serial} dir="ltr" onChange={(e) => setSerial(e.target.value)} />
        </Field>
        <div className="store-row">
          <Field label={t('supermarket.eta.os_version')}>
            <Input value={osVersion} dir="ltr" onChange={(e) => setOsVersion(e.target.value)} />
          </Field>
          <Field label={t('supermarket.eta.model')}>
            <Input value={model} dir="ltr" onChange={(e) => setModel(e.target.value)} />
          </Field>
        </div>
        <Field
          label={t('supermarket.eta.pre_shared_key')}
          helper={pos.has_key ? t('supermarket.eta.secret_kept') : t('supermarket.eta.secret_none')}
        >
          <Input
            type="password"
            value={key}
            dir="ltr"
            autoComplete="new-password"
            onChange={(e) => setKey(e.target.value)}
          />
        </Field>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function Receipts({
  t,
  me,
  locale,
  settings,
  onChange,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly settings: EtaSettings;
  readonly onChange: (next: EtaSettings) => void;
}): React.JSX.Element {
  const [status, setStatus] = useState<EtaStatus | ''>('');
  const load = useCallback(
    (signal: AbortSignal) => loadEtaReceipts(locale, status, signal),
    [locale, status],
  );
  const list = useResource(load);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retry = async (id: string): Promise<void> => {
    setRetrying(id);
    setError(null);
    try {
      onChange(await retryEta(locale, id));
      list.reload();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    }
    setRetrying(null);
  };
  return (
    <section className="store-card">
      <h2>{t('supermarket.eta.sent')}</h2>
      <ul className="store-counts">
        {STATUSES.map((s) => (
          <li key={s}>
            <Badge tone={etaTone(s)}>{t(`supermarket.eta.status_${s}`)}</Badge>
            <strong>{String(settings.counts[s] ?? 0)}</strong>
          </li>
        ))}
      </ul>
      <p className="store-muted">{t('supermarket.eta.sent_help')}</p>
      <Select
        value={status}
        aria-label={t('supermarket.eta.show')}
        onChange={(e) => setStatus(e.target.value as EtaStatus | '')}
      >
        <option value="">{t('supermarket.eta.all')}</option>
        {STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`supermarket.eta.status_${s}`)}
          </option>
        ))}
      </Select>
      {error ? (
        <p className="store-failure" role="alert">
          {error}
        </p>
      ) : null}
      {list.state.status === 'loading' ? <LoadingState t={t} rows={4} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.eta.none')}
          description={t('supermarket.eta.none_help')}
          action={null}
        />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.eta.number'),
            t('supermarket.eta.branch'),
            t('supermarket.eta.made'),
            t('supermarket.eta.state'),
            '',
          ]}
          rows={list.state.value.map((r) => [
            <Cell key="n" label={t('supermarket.eta.number')}>
              <span dir="ltr">{r.receipt_number}</span>
              {r.type === 'r' ? ` · ${t('supermarket.eta.return')}` : ''}
            </Cell>,
            <Cell key="b" label={t('supermarket.eta.branch')}>
              {r.branch}
            </Cell>,
            <Cell key="m" label={t('supermarket.eta.made')}>
              {when(r.created_at, me, locale)}
            </Cell>,
            <Cell key="s" label={t('supermarket.eta.state')}>
              <Badge tone={etaTone(r.status)}>{t(`supermarket.eta.status_${r.status}`)}</Badge>
              {r.last_error ? <small className="store-muted"> {r.last_error}</small> : null}
            </Cell>,
            r.status === 'failed' || r.status === 'invalid' ? (
              <Button
                key="a"
                variant="secondary"
                size="sm"
                loading={retrying === r.id}
                onClick={() => void retry(r.id)}
              >
                {t('supermarket.eta.retry')}
              </Button>
            ) : (
              <span key="a" />
            ),
          ])}
        />
      ) : null}
    </section>
  );
}
