'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, fetchMany } from '../../lib/api-client';
import { saveFreshSettings } from '../../lib/fresh';
import {
  loadBranches,
  loadPaymentMethods,
  loadReasons,
  loadStaff,
  removeStaff,
  saveBranch,
  savePaymentMethod,
  saveReason,
  saveStaff,
} from '../../lib/restaurant';
import type { Branch, PaymentKind, StaffMember, StaffRole } from '../../lib/restaurant';
import {
  loadCovers,
  loadOnlineSettings,
  saveCovers,
  saveOnlineSettings,
  shopLink,
} from '../../lib/online';
import type { OnlineSettings } from '../../lib/online';
import {
  isMoneyText,
  loadStoreProducts,
  saveStoreProduct,
  sellsFood,
  storeKindKey,
} from '../../lib/supermarket';
import type { CatalogueProduct, SupermarketMe } from '../../lib/supermarket';
import type { Warehouse } from '../../lib/warehouse';
import {
  Badge,
  Button,
  Choice,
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

import { moneyText, problemText, productName, storeBase, StoreGate } from './supermarket-parts';
import type { Surface } from './supermarket-parts';
import { EtaSetup } from './eta-setup';
import { StyleDialog } from './styles';
import { PinDialog } from './till';

const TABS = [
  'branches',
  'team',
  'payments',
  'products',
  'scales',
  'online',
  'e_receipts',
] as const;
type Tab = (typeof TABS)[number];

/** `/admin/supermarket` — the owner sets the supermarket up: branches, team, payments, barcodes. */
export function SupermarketSetup({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.setup.title')}
      description={t('supermarket.setup.help')}
      need="owner"
    >
      {(me, reloadMe) => <Setup me={me} locale={locale} surface={surface} reloadMe={reloadMe} />}
    </StoreGate>
  );
}

function Setup({
  me,
  locale,
  surface,
  reloadMe,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly surface: Surface;
  readonly reloadMe: () => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  // The open tab survives the page reloading what it knows (after a save).
  const [tab, setTabState] = useState<Tab>(() => {
    const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1);
    return (TABS as readonly string[]).includes(hash) ? (hash as Tab) : 'branches';
  });
  const setTab = (next: Tab): void => {
    setTabState(next);
    window.history.replaceState(null, '', `#${next}`);
  };
  const [pin, setPin] = useState(false);
  const base = storeBase(locale, surface);
  const steps = [
    { done: me.branches.length > 0, label: t('supermarket.setup.step_branch') },
    {
      done: me.branches.length > 0 && me.branches.every((b) => b.warehouse_id),
      label: t('supermarket.setup.step_warehouse'),
    },
    {
      done: me.approvers.some((a) => a.branch_id !== null),
      label: t('supermarket.setup.step_team'),
    },
    { done: me.has_pin, label: t('supermarket.setup.step_pin') },
  ];
  return (
    <>
      <section className="store-card">
        <h2>{t('supermarket.setup.checklist')}</h2>
        <ol className="store-steps">
          {steps.map((s) => (
            <li key={s.label} data-done={s.done}>
              <span aria-hidden="true">{s.done ? '✓' : '•'}</span>
              {s.label}
            </li>
          ))}
        </ol>
        <div className="store-row">
          <Link className="button button--primary button--md" href={`${base}/till`}>
            <span>{t('supermarket.setup.open_till')}</span>
          </Link>
          <Link className="button button--secondary button--md" href={`${base}/store-day`}>
            <span>{t('supermarket.nav.day')}</span>
          </Link>
          <Link className="button button--secondary button--md" href={`${base}/inventory`}>
            <span>{t('supermarket.setup.add_products')}</span>
          </Link>
          <Button variant="secondary" onClick={() => setPin(true)}>
            {me.has_pin ? t('supermarket.pin.change') : t('supermarket.pin.set')}
          </Button>
        </div>
      </section>
      <div className="store-tabs" role="tablist" aria-label={t(storeKindKey(me))}>
        {TABS.filter((key) => key !== 'scales' || sellsFood(me)).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {t(`supermarket.setup.tab_${key}`)}
          </button>
        ))}
      </div>
      {tab === 'branches' ? <Branches t={t} locale={locale} onChange={reloadMe} /> : null}
      {tab === 'team' ? <Team t={t} locale={locale} onChange={reloadMe} /> : null}
      {tab === 'payments' ? <Payments t={t} locale={locale} onChange={reloadMe} /> : null}
      {tab === 'products' ? <Products t={t} me={me} locale={locale} /> : null}
      {tab === 'scales' ? <Scales t={t} me={me} locale={locale} onChange={reloadMe} /> : null}
      {tab === 'online' ? <OnlineSetup t={t} locale={locale} /> : null}
      {tab === 'e_receipts' ? <EtaSetup t={t} me={me} locale={locale} /> : null}
      {pin ? (
        <PinDialog
          t={t}
          locale={locale}
          onClose={() => setPin(false)}
          onDone={() => {
            setPin(false);
            reloadMe();
          }}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Branches, each with the warehouse its tills sell from
// ---------------------------------------------------------------------------

function useWarehouses(locale: Locale): Warehouse[] {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    fetchMany<Warehouse>('/warehouses', {
      locale,
      signal: controller.signal,
      query: { per_page: '100' },
    }).then(
      (result) => setWarehouses(result.items.filter((w) => w.is_active)),
      () => undefined,
    );
    return () => controller.abort();
  }, [locale]);
  return warehouses;
}

function Branches({
  t,
  locale,
  onChange,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly onChange: () => void;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadBranches(locale, signal), [locale]);
  const branches = useResource(load);
  const warehouses = useWarehouses(locale);
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const name = (id: string | null): string => {
    const w = warehouses.find((x) => x.id === id);
    return w ? (locale === 'ar' ? w.name_ar : w.name_en) : '';
  };
  if (branches.state.status === 'loading') return <LoadingState t={t} rows={4} />;
  if (branches.state.status === 'error')
    return <ErrorState t={t} error={branches.state.error} onRetry={branches.reload} />;
  const list = branches.state.value;
  return (
    <section className="store-card">
      <div className="store-row store-row--between">
        <p className="store-muted">{t('supermarket.branches.help')}</p>
        <Button onClick={() => setEditing('new')}>{t('supermarket.branches.add')}</Button>
      </div>
      {list.length === 0 ? (
        <EmptyState
          title={t('supermarket.branches.none')}
          description={t('supermarket.branches.none_help')}
          action={null}
        />
      ) : (
        <DataTable
          headers={[
            t('supermarket.branches.name'),
            t('supermarket.branches.tax'),
            t('supermarket.branches.warehouse'),
            '',
          ]}
          rows={list.map((b) => [
            <Cell key="n" label={t('supermarket.branches.name')}>
              {b.name}{' '}
              {b.archived ? <Badge tone="cancelled">{t('supermarket.archived')}</Badge> : null}
            </Cell>,
            <Cell key="t" label={t('supermarket.branches.tax')}>
              <span dir="ltr">{b.tax_rate}%</span>
            </Cell>,
            <Cell key="w" label={t('supermarket.branches.warehouse')}>
              {b.warehouse_id ? (
                name(b.warehouse_id)
              ) : (
                <Badge tone="warning">{t('supermarket.branches.no_warehouse')}</Badge>
              )}
            </Cell>,
            <Button key="e" variant="secondary" size="sm" onClick={() => setEditing(b)}>
              {t('supermarket.edit')}
            </Button>,
          ])}
        />
      )}
      {editing ? (
        <BranchDialog
          t={t}
          locale={locale}
          branch={editing === 'new' ? null : editing}
          warehouses={warehouses}
          onClose={() => setEditing(null)}
          onSaved={(value) => {
            branches.replace(value);
            setEditing(null);
            onChange();
          }}
        />
      ) : null}
    </section>
  );
}

function BranchDialog({
  t,
  locale,
  branch,
  warehouses,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly branch: Branch | null;
  readonly warehouses: readonly Warehouse[];
  readonly onClose: () => void;
  readonly onSaved: (branches: Branch[]) => void;
}): React.JSX.Element {
  const [name, setName] = useState(branch?.name ?? '');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [phone, setPhone] = useState(branch?.phone ?? '');
  const [tax, setTax] = useState(branch?.tax_rate ?? '14.00');
  const [warehouse, setWarehouse] = useState(branch?.warehouse_id ?? '');
  const [archived, setArchived] = useState(branch?.archived ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = name.trim().length > 0 && /^\d{1,3}(\.\d{1,2})?$/.test(tax.trim()) && warehouse !== '';
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        address: address.trim() || null,
        phone: phone.trim() || null,
        tax_rate: tax.trim(),
      };
      let saved = await saveBranch(
        locale,
        branch?.id ?? null,
        branch ? { ...body, warehouse_id: warehouse, archived } : body,
      );
      if (!branch) {
        // A new branch gets its warehouse in a second step (the shared branch form takes it on edit).
        const created = saved.find((b) => b.name === body.name);
        if (created) saved = await saveBranch(locale, created.id, { warehouse_id: warehouse });
      }
      onSaved(saved);
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={branch ? t('supermarket.branches.edit') : t('supermarket.branches.add')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <Field label={t('supermarket.branches.name')} required>
          <Input value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('supermarket.branches.address')}>
          <Input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        <Field label={t('supermarket.branches.phone')}>
          <Input
            value={phone}
            dir="ltr"
            maxLength={40}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.branches.tax')} helper={t('supermarket.branches.tax_help')}>
          <Input
            value={tax}
            dir="ltr"
            inputMode="decimal"
            onChange={(e) => setTax(e.target.value)}
          />
        </Field>
        <Field
          label={t('supermarket.branches.warehouse')}
          helper={t('supermarket.branches.warehouse_help')}
          required
        >
          <Select value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
            <option value="">{t('supermarket.branches.pick_warehouse')}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {locale === 'ar' ? w.name_ar : w.name_en}
              </option>
            ))}
          </Select>
        </Field>
        {warehouses.length === 0 ? (
          <p className="store-failure">{t('supermarket.branches.no_warehouses')}</p>
        ) : null}
        {branch ? (
          <Toggle
            label={t('supermarket.branches.archive')}
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
          />
        ) : null}
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// The team: cashiers and supervisors, one branch each
// ---------------------------------------------------------------------------

function Team({
  t,
  locale,
  onChange,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly onChange: () => void;
}): React.JSX.Element {
  const loadPeople = useCallback((signal: AbortSignal) => loadStaff(locale, signal), [locale]);
  const people = useResource(loadPeople);
  const loadPlaces = useCallback((signal: AbortSignal) => loadBranches(locale, signal), [locale]);
  const places = useResource(loadPlaces);
  const [error, setError] = useState<string | null>(null);
  const [covers, setCovers] = useState<Record<string, string[]>>({});
  const [covering, setCovering] = useState<StaffMember | null>(null);
  useEffect(() => {
    loadCovers(locale).then(setCovers, () => setCovers({}));
  }, [locale]);
  if (people.state.status === 'loading' || places.state.status === 'loading')
    return <LoadingState t={t} rows={4} />;
  if (people.state.status === 'error')
    return <ErrorState t={t} error={people.state.error} onRetry={people.reload} />;
  if (places.state.status === 'error')
    return <ErrorState t={t} error={places.state.error} onRetry={places.reload} />;
  const branches = places.state.value.filter((b) => !b.archived);
  const list = people.state.value;
  const assign = async (person: StaffMember, role: string, branchId: string): Promise<void> => {
    setError(null);
    try {
      const saved =
        role === ''
          ? await removeStaff(locale, person.employee_id)
          : await saveStaff(locale, person.employee_id, {
              branch_id: branchId,
              // The supermarket's roles travel through the shared team form.
              role: role as StaffRole,
              job_title: person.restaurant?.job_title ?? null,
              working_days: person.restaurant?.working_days ?? [],
              shift_start: person.restaurant?.shift_start ?? null,
              shift_end: person.restaurant?.shift_end ?? null,
              break_minutes: person.restaurant?.break_minutes ?? 0,
              active: true,
            });
      people.replace(saved);
      onChange();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    }
  };
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.team.help')}</p>
      {error ? (
        <p className="store-failure" role="alert">
          {error}
        </p>
      ) : null}
      {branches.length === 0 ? (
        <EmptyState
          title={t('supermarket.branches.none')}
          description={t('supermarket.team.branch_first')}
          action={null}
        />
      ) : list.length === 0 ? (
        <EmptyState
          title={t('supermarket.team.none')}
          description={t('supermarket.team.none_help')}
          action={null}
        />
      ) : (
        <DataTable
          headers={[
            t('supermarket.team.person'),
            t('supermarket.team.role'),
            t('supermarket.team.branch'),
            t('supermarket.team.covers'),
          ]}
          rows={list.map((person) => {
            const role = person.restaurant?.role ?? '';
            const branchId = person.restaurant?.branch.id ?? branches[0]?.id ?? '';
            return [
              <Cell key="p" label={t('supermarket.team.person')}>
                {person.name}
                {!person.has_login ? (
                  <Badge tone="warning">{t('supermarket.team.no_login')}</Badge>
                ) : null}
              </Cell>,
              <Cell key="r" label={t('supermarket.team.role')}>
                <Select
                  value={role}
                  aria-label={t('supermarket.team.role')}
                  onChange={(e) => void assign(person, e.target.value, branchId)}
                >
                  <option value="">{t('supermarket.team.none_role')}</option>
                  <option value="cashier">{t('supermarket.role.cashier')}</option>
                  <option value="supervisor">{t('supermarket.role.supervisor')}</option>
                  <option value="branch_manager">{t('supermarket.role.branch_manager')}</option>
                  <option value="buyer">{t('supermarket.role.buyer')}</option>
                  <option value="picker">{t('supermarket.role.picker')}</option>
                  <option value="delivery">{t('supermarket.role.delivery')}</option>
                </Select>
              </Cell>,
              <Cell key="b" label={t('supermarket.team.branch')}>
                <Select
                  value={branchId}
                  disabled={role === ''}
                  aria-label={t('supermarket.team.branch')}
                  onChange={(e) => void assign(person, role, e.target.value)}
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Cell>,
              <Cell key="c" label={t('supermarket.team.covers')}>
                {role && role !== 'buyer' && branches.length > 1 ? (
                  <Button variant="ghost" size="sm" onClick={() => setCovering(person)}>
                    {(covers[person.employee_id] ?? []).length
                      ? branches
                          .filter((b) => (covers[person.employee_id] ?? []).includes(b.id))
                          .map((b) => b.name)
                          .join('، ')
                      : t('supermarket.team.covers_none')}
                  </Button>
                ) : (
                  <span className="store-muted">—</span>
                )}
              </Cell>,
            ];
          })}
        />
      )}
      {covering ? (
        <CoversDialog
          t={t}
          locale={locale}
          person={covering}
          branches={branches.filter((b) => b.id !== covering.restaurant?.branch.id)}
          chosen={covers[covering.employee_id] ?? []}
          onSaved={(next) => {
            setCovers(next);
            setCovering(null);
          }}
          onClose={() => setCovering(null)}
        />
      ) : null}
    </section>
  );
}

function CoversDialog({
  t,
  locale,
  person,
  branches,
  chosen,
  onSaved,
  onClose,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly person: StaffMember;
  readonly branches: readonly { readonly id: string; readonly name: string }[];
  readonly chosen: readonly string[];
  readonly onSaved: (covers: Record<string, string[]>) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set(chosen));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      onSaved(await saveCovers(locale, person.employee_id, [...ids]));
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <Modal
      open
      title={t('supermarket.team.covers_title', { name: person.name })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <Button loading={busy} onClick={() => void save()}>
          {t('supermarket.team.covers_save')}
        </Button>
      }
    >
      <p className="store-muted">{t('supermarket.team.covers_help')}</p>
      {branches.map((b) => (
        <Choice
          key={b.id}
          type="checkbox"
          label={b.name}
          checked={ids.has(b.id)}
          onChange={(e) => {
            const next = new Set(ids);
            if (e.target.checked) next.add(b.id);
            else next.delete(b.id);
            setIds(next);
          }}
        />
      ))}
      {failed ? (
        <p className="store-failure" role="alert">
          {t('supermarket.save_failed')}
        </p>
      ) : null}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Online orders: each branch's page (phase 4)
// ---------------------------------------------------------------------------

function OnlineSetup({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadOnlineSettings(locale, signal), [locale]);
  const list = useResource(load);
  if (list.state.status === 'loading') return <LoadingState t={t} rows={3} />;
  if (list.state.status === 'error')
    return <ErrorState t={t} error={list.state.error} onRetry={list.reload} />;
  return (
    <section className="store-card">
      <h2>{t('supermarket.online_setup.title')}</h2>
      <p className="store-muted">{t('supermarket.online_setup.help')}</p>
      {list.state.value.length === 0 ? (
        <p className="store-muted">{t('supermarket.team.branch_first')}</p>
      ) : (
        list.state.value.map((row) => (
          <OnlineBranch
            key={row.branch.id}
            t={t}
            locale={locale}
            row={row}
            onSaved={list.replace}
          />
        ))
      )}
    </section>
  );
}

function OnlineBranch({
  t,
  locale,
  row,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly row: OnlineSettings;
  readonly onSaved: (list: OnlineSettings[]) => void;
}): React.JSX.Element {
  const [enabled, setEnabled] = useState(row.enabled);
  const [fee, setFee] = useState(row.delivery_fee);
  const [min, setMin] = useState(row.min_order);
  const [note, setNote] = useState(row.note ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link =
    row.slug && typeof window !== 'undefined'
      ? shopLink(window.location.origin, locale, row.slug)
      : null;
  const save = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      onSaved(
        await saveOnlineSettings(locale, row.branch.id, {
          enabled,
          delivery_fee: fee,
          min_order: min,
          note: note.trim() || null,
        }),
      );
      setMessage(t('supermarket.online_setup.saved'));
    } catch (failure) {
      setMessage(
        failure instanceof ApiError && failure.fields.enabled
          ? t('supermarket.online_setup.warehouse_first')
          : t('supermarket.save_failed'),
      );
    }
    setBusy(false);
  };
  const copy = async (): Promise<void> => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="online-setup">
      <h3>{row.branch.name}</h3>
      <Toggle
        label={t('supermarket.online_setup.enabled')}
        checked={enabled}
        onChange={(e) => setEnabled(e.target.checked)}
      />
      <div className="online-setup__grid">
        <Field label={t('supermarket.online_setup.fee')}>
          <Input
            value={fee}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setFee(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.online_setup.min')}>
          <Input
            value={min}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setMin(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.online_setup.note')}>
          <Input
            value={note}
            maxLength={300}
            placeholder={t('supermarket.online_setup.note_hint')}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </div>
      <div className="online-setup__actions">
        <Button
          loading={busy}
          disabled={!isMoneyText(fee) || !isMoneyText(min)}
          onClick={() => void save()}
        >
          {t('supermarket.online_setup.save')}
        </Button>
        {link && row.enabled ? (
          <>
            <a
              href={link}
              target="_blank"
              rel="noreferrer"
              dir="ltr"
              className="online-setup__link"
            >
              {link}
            </a>
            <Button variant="secondary" size="sm" onClick={() => void copy()}>
              {copied ? t('supermarket.online_setup.copied') : t('supermarket.online_setup.copy')}
            </Button>
          </>
        ) : null}
        {message ? <span role="status">{message}</span> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Payment methods and refund reasons (shared with the restaurant setup)
// ---------------------------------------------------------------------------

function Payments({
  t,
  locale,
  onChange,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly onChange: () => void;
}): React.JSX.Element {
  const loadMethods = useCallback(
    (signal: AbortSignal) => loadPaymentMethods(locale, signal),
    [locale],
  );
  const methods = useResource(loadMethods);
  const loadWhy = useCallback(
    (signal: AbortSignal) => loadReasons(locale, 'refund', signal),
    [locale],
  );
  const reasons = useResource(loadWhy);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PaymentKind>('card');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>): Promise<void> => {
    setError(null);
    try {
      await action();
      onChange();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    }
  };
  return (
    <section className="store-card store-split">
      <div>
        <h2>{t('supermarket.payments.methods')}</h2>
        <p className="store-muted">{t('supermarket.payments.methods_help')}</p>
        {methods.state.status === 'loading' ? <LoadingState t={t} rows={3} /> : null}
        {methods.state.status === 'error' ? (
          <ErrorState t={t} error={methods.state.error} onRetry={methods.reload} />
        ) : null}
        {methods.state.status === 'ready' ? (
          <ul className="store-list">
            {methods.state.value.map((m) => (
              <li key={m.id}>
                <span>
                  {m.name} <small>{t(`supermarket.payments.kind_${m.kind}`)}</small>
                </span>
                <Toggle
                  label={t('supermarket.payments.active')}
                  checked={m.active}
                  onChange={(e) =>
                    void run(async () =>
                      methods.replace([
                        ...(await savePaymentMethod(locale, m.id, { active: e.target.checked })),
                      ]),
                    )
                  }
                />
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="store-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim())
              void run(async () => {
                methods.replace([
                  ...(await savePaymentMethod(locale, null, { name: name.trim(), kind })),
                ]);
                setName('');
              });
          }}
        >
          <Input
            value={name}
            maxLength={60}
            placeholder={t('supermarket.payments.new_method')}
            aria-label={t('supermarket.payments.new_method')}
            onChange={(e) => setName(e.target.value)}
          />
          <Select
            value={kind}
            aria-label={t('supermarket.payments.kind')}
            onChange={(e) => setKind(e.target.value as PaymentKind)}
          >
            {(['cash', 'card', 'other'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`supermarket.payments.kind_${k}`)}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="secondary" disabled={!name.trim()}>
            {t('supermarket.add')}
          </Button>
        </form>
      </div>
      <div>
        <h2>{t('supermarket.payments.reasons')}</h2>
        <p className="store-muted">{t('supermarket.payments.reasons_help')}</p>
        {reasons.state.status === 'loading' ? <LoadingState t={t} rows={3} /> : null}
        {reasons.state.status === 'error' ? (
          <ErrorState t={t} error={reasons.state.error} onRetry={reasons.reload} />
        ) : null}
        {reasons.state.status === 'ready' ? (
          <ul className="store-list">
            {reasons.state.value
              .filter((r) => r.kind === 'refund')
              .map((r) => (
                <li key={r.id}>
                  <span>{r.name}</span>
                  <Toggle
                    label={t('supermarket.payments.active')}
                    checked={r.active}
                    onChange={(e) =>
                      void run(async () =>
                        reasons.replace([
                          ...(await saveReason(locale, r.id, { active: e.target.checked })),
                        ]),
                      )
                    }
                  />
                </li>
              ))}
          </ul>
        ) : null}
        <form
          className="store-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (reason.trim())
              void run(async () => {
                reasons.replace([
                  ...(await saveReason(locale, null, { kind: 'refund', name: reason.trim() })),
                ]);
                setReason('');
              });
          }}
        >
          <Input
            value={reason}
            maxLength={100}
            placeholder={t('supermarket.payments.new_reason')}
            aria-label={t('supermarket.payments.new_reason')}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={!reason.trim()}>
            {t('supermarket.add')}
          </Button>
        </form>
      </div>
      {error ? (
        <p className="store-failure" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Products: barcodes, and selling by weight
// ---------------------------------------------------------------------------

function Products({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadStoreProducts(locale, signal), [locale]);
  const products = useResource(load);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<CatalogueProduct | null>(null);
  const [styling, setStyling] = useState<CatalogueProduct | null>(null);
  if (products.state.status === 'loading') return <LoadingState t={t} rows={6} />;
  if (products.state.status === 'error')
    return <ErrorState t={t} error={products.state.error} onRetry={products.reload} />;
  const all = products.state.value;
  const words = query.trim().toLowerCase();
  // A style's sizes and colours are found through it, not listed one by one.
  const variantsOf = (id: string): CatalogueProduct[] => all.filter((v) => v.style?.id === id);
  const hay = (p: CatalogueProduct): string =>
    [p, ...variantsOf(p.id)]
      .map((x) => `${x.name_ar} ${x.name_en} ${x.sku} ${x.barcodes.map((b) => b.code).join(' ')}`)
      .join(' ')
      .toLowerCase();
  const list = all
    .filter((p) => !p.style)
    .filter((p) => !words || hay(p).includes(words))
    .slice(0, 100);
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.products.help')}</p>
      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('supermarket.products.search')}
        aria-label={t('supermarket.products.search')}
      />
      {all.length === 0 ? (
        <EmptyState
          title={t('supermarket.products.none')}
          description={t('supermarket.products.none_help')}
          action={null}
        />
      ) : (
        <DataTable
          headers={[
            t('supermarket.products.name'),
            t('supermarket.products.price'),
            t('supermarket.products.barcodes'),
            '',
          ]}
          rows={list.map((p) => [
            <Cell key="n" label={t('supermarket.products.name')}>
              {productName(p, locale)} <small dir="ltr">{p.sku}</small>
              {p.sold_by_weight ? (
                <Badge tone="info">{t('supermarket.products.by_weight')}</Badge>
              ) : null}
              {p.scale_code ? (
                <Badge tone="info">
                  {t('supermarket.products.scale_code_badge', { code: p.scale_code })}
                </Badge>
              ) : null}
            </Cell>,
            <Cell key="p" label={t('supermarket.products.price')}>
              <span className="store-num">{moneyText(p.price, me, locale)}</span>
            </Cell>,
            <Cell key="b" label={t('supermarket.products.barcodes')}>
              {p.is_style ? (
                <Badge tone="info">
                  {t('supermarket.styles.count', { count: String(variantsOf(p.id).length) })}
                </Badge>
              ) : p.barcodes.length === 0 ? (
                <Badge tone="warning">{t('supermarket.products.no_barcode')}</Badge>
              ) : (
                <span dir="ltr">
                  {p.barcodes
                    .map((b) =>
                      b.pack_quantity === '1' ? b.code : `${b.code} ×${b.pack_quantity}`,
                    )
                    .join(', ')}
                </span>
              )}
            </Cell>,
            <span key="e" className="store-row-actions">
              {p.is_style ? null : (
                <Button variant="secondary" size="sm" onClick={() => setEditing(p)}>
                  {t('supermarket.edit')}
                </Button>
              )}
              {p.sold_by_weight ? null : (
                <Button variant="ghost" size="sm" onClick={() => setStyling(p)}>
                  {t('supermarket.styles.open')}
                </Button>
              )}
            </span>,
          ])}
        />
      )}
      {styling ? (
        <StyleDialog
          t={t}
          me={me}
          locale={locale}
          product={styling}
          onClose={() => {
            setStyling(null);
            products.reload();
          }}
        />
      ) : null}
      {editing ? (
        <ProductDialog
          t={t}
          locale={locale}
          product={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            products.replace(all.map((p) => (p.id === saved.id ? saved : p)));
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function ProductDialog({
  t,
  locale,
  product,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly product: CatalogueProduct;
  readonly onClose: () => void;
  readonly onSaved: (product: CatalogueProduct) => void;
}): React.JSX.Element {
  const [weighed, setWeighed] = useState(product.sold_by_weight);
  const [direct, setDirect] = useState(product.order_direct);
  const [scaleCode, setScaleCode] = useState(product.scale_code ?? '');
  const [codes, setCodes] = useState(product.barcodes.map((b) => ({ ...b })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok =
    codes.every(
      (c) =>
        /^[0-9A-Za-z-]{3,64}$/.test(c.code) &&
        /^\d{1,9}(\.\d{1,3})?$/.test(c.pack_quantity) &&
        c.pack_quantity !== '0',
    ) &&
    (scaleCode === '' || (weighed && /^[0-9]{5}$/.test(scaleCode)));
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await saveStoreProduct(locale, product.id, {
          sold_by_weight: weighed,
          order_direct: direct,
          scale_code: weighed && scaleCode ? scaleCode : null,
          barcodes: codes,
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
      title={productName(product, locale)}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <Toggle
          label={t('supermarket.products.by_weight_help')}
          checked={weighed}
          onChange={(e) => setWeighed(e.target.checked)}
        />
        {weighed ? (
          <Field label={t('supermarket.products.scale_code')}>
            <Input
              value={scaleCode}
              dir="ltr"
              inputMode="numeric"
              maxLength={5}
              placeholder="00042"
              onChange={(e) => setScaleCode(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        ) : null}
        {weighed ? (
          <p className="store-muted">{t('supermarket.products.scale_code_help')}</p>
        ) : null}
        <Toggle
          label={t('supermarket.products.order_direct_help')}
          checked={direct}
          onChange={(e) => setDirect(e.target.checked)}
        />
        <h3>{t('supermarket.products.barcodes')}</h3>
        <p className="store-muted">{t('supermarket.products.barcodes_help')}</p>
        {codes.map((code, index) => (
          <div key={index} className="store-row">
            <Input
              value={code.code}
              dir="ltr"
              aria-label={t('supermarket.products.code')}
              placeholder={t('supermarket.products.code')}
              autoFocus={index === codes.length - 1 && code.code === ''}
              onChange={(e) =>
                setCodes((c) =>
                  c.map((x, i) => (i === index ? { ...x, code: e.target.value.trim() } : x)),
                )
              }
            />
            <Input
              value={code.pack_quantity}
              dir="ltr"
              inputMode="decimal"
              aria-label={t('supermarket.products.pack')}
              onChange={(e) =>
                setCodes((c) =>
                  c.map((x, i) =>
                    i === index ? { ...x, pack_quantity: e.target.value.trim() } : x,
                  ),
                )
              }
            />
            <button
              type="button"
              className="store-link store-link--danger"
              onClick={() => setCodes((c) => c.filter((_, i) => i !== index))}
            >
              {t('supermarket.till.remove')}
            </button>
          </div>
        ))}
        <button
          type="button"
          className="store-link"
          onClick={() => setCodes((c) => [...c, { code: '', pack_quantity: '1' }])}
        >
          {t('supermarket.products.add_code')}
        </button>
        <p className="store-muted">{t('supermarket.products.pack_help')}</p>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Scales and expiry (phase 2b)
// ---------------------------------------------------------------------------

function Scales({
  t,
  me,
  locale,
  onChange,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly onChange: () => void;
}): React.JSX.Element {
  const [prefix, setPrefix] = useState(me.scale_prefix);
  const [days, setDays] = useState(String(me.expiry_warning_days));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = /^2[0-9]$/.test(prefix) && /^\d{1,2}$/.test(days) && Number(days) <= 60;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await saveFreshSettings(locale, {
        scale_prefix: prefix,
        expiry_warning_days: Number(days),
      });
      setSaved(true);
      onChange();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  const example = `${prefix}00042012506`.slice(0, 13);
  return (
    <section className="store-card">
      <h2>{t('supermarket.scales.title')}</h2>
      <p className="store-muted">{t('supermarket.scales.help')}</p>
      <div className="store-form">
        <Field label={t('supermarket.scales.prefix')}>
          <Input
            value={prefix}
            dir="ltr"
            inputMode="numeric"
            maxLength={2}
            onChange={(e) => setPrefix(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <p className="store-muted">{t('supermarket.scales.example', { code: example })}</p>
        <Field label={t('supermarket.scales.warning_days')}>
          <Input
            value={days}
            dir="ltr"
            inputMode="numeric"
            maxLength={2}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <p className="store-muted">{t('supermarket.scales.warning_help')}</p>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
        {saved ? <p role="status">{t('supermarket.scales.saved')}</p> : null}
        <div className="store-row">
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </div>
      </div>
    </section>
  );
}
