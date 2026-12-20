'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useMemo, useState } from 'react';

import { endPromotion, loadPromotions, savePromotion } from '../../lib/promotions';
import type { Promotion, PromotionInput, PromotionKind } from '../../lib/promotions';
import { isMoneyText, loadCatalogue, searchCatalogue } from '../../lib/supermarket';
import type { CatalogueProduct, SupermarketMe } from '../../lib/supermarket';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
} from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { moneyText, problemText, productName, StoreGate, when } from './supermarket-parts';
import type { Surface } from './supermarket-parts';

const KINDS: readonly PromotionKind[] = ['percent', 'amount', 'multibuy', 'buy_get'];
/** Saturday first, as an Egyptian week runs; values are ISO weekdays (1 Monday … 7 Sunday). */
const WEEK = [6, 7, 1, 2, 3, 4, 5] as const;

/** `/…/promotions` — offers the till applies by itself. */
export function SupermarketPromotions({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.promotions.title')}
      description={t('supermarket.promotions.help')}
      need="prices"
    >
      {(me) => <Promotions me={me} locale={locale} />}
    </StoreGate>
  );
}

function Promotions({
  me,
  locale,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [history, setHistory] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) => loadPromotions(locale, history, signal),
    [locale, history],
  );
  const list = useResource(load);
  const loadProducts = useCallback(
    (signal: AbortSignal) => loadCatalogue(locale, signal),
    [locale],
  );
  const products = useResource(loadProducts);
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const byId = useMemo(
    () =>
      new Map(
        (products.state.status === 'ready' ? products.state.value : []).map((p) => [p.id, p]),
      ),
    [products.state],
  );
  const end = async (id: string): Promise<void> => {
    setEnding(id);
    setError(null);
    try {
      await endPromotion(locale, id);
      list.reload();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    }
    setEnding(null);
  };
  return (
    <section className="store-card">
      <div className="store-row">
        <Select
          value={history ? 'all' : 'current'}
          aria-label={t('supermarket.promotions.show')}
          onChange={(e) => setHistory(e.target.value === 'all')}
        >
          <option value="current">{t('supermarket.promotions.current')}</option>
          <option value="all">{t('supermarket.promotions.with_ended')}</option>
        </Select>
        <Button disabled={products.state.status !== 'ready'} onClick={() => setEditing('new')}>
          {t('supermarket.promotions.new')}
        </Button>
      </div>
      {error ? (
        <p className="store-failure" role="alert">
          {error}
        </p>
      ) : null}
      {list.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.promotions.none')}
          description={t('supermarket.promotions.none_help')}
          action={null}
        />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.promotions.name'),
            t('supermarket.promotions.offer'),
            t('supermarket.promotions.products'),
            t('supermarket.promotions.when'),
            t('supermarket.promotions.status'),
            '',
          ]}
          rows={list.state.value.map((p) => [
            <Cell key="n" label={t('supermarket.promotions.name')}>
              {p.name}
            </Cell>,
            <Cell key="o" label={t('supermarket.promotions.offer')}>
              {offerText(t, p, me, locale)}
            </Cell>,
            <Cell key="p" label={t('supermarket.promotions.products')}>
              {p.product_ids
                .slice(0, 3)
                .map((id) => {
                  const product = byId.get(id);
                  return product ? productName(product, locale) : '—';
                })
                .join('، ')}
              {p.product_ids.length > 3
                ? ` ${t('supermarket.promotions.more', { count: String(p.product_ids.length - 3) })}`
                : ''}
            </Cell>,
            <Cell key="w" label={t('supermarket.promotions.when')}>
              {when(p.starts_at, me, locale)}
              {p.ends_at ? ` → ${when(p.ends_at, me, locale)}` : ''}
              {p.time_from && p.time_to ? (
                <small dir="ltr">
                  {' '}
                  {p.time_from}–{p.time_to}
                </small>
              ) : null}
            </Cell>,
            <Cell key="s" label={t('supermarket.promotions.status')}>
              <Badge
                tone={
                  p.status === 'running'
                    ? 'success'
                    : p.status === 'scheduled'
                      ? 'info'
                      : 'cancelled'
                }
              >
                {t(`supermarket.promotions.status_${p.status}`)}
              </Badge>
            </Cell>,
            p.status === 'ended' ? (
              <span key="a" />
            ) : (
              <div key="a" className="store-row">
                <Button variant="secondary" size="sm" onClick={() => setEditing(p)}>
                  {t('supermarket.edit')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={ending === p.id}
                  onClick={() => void end(p.id)}
                >
                  {t('supermarket.promotions.end')}
                </Button>
              </div>
            ),
          ])}
        />
      ) : null}
      {editing && products.state.status === 'ready' ? (
        <PromotionDialog
          t={t}
          me={me}
          locale={locale}
          promotion={editing === 'new' ? null : editing}
          products={products.state.value}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function offerText(t: Translator, p: Promotion, me: SupermarketMe, locale: Locale): string {
  switch (p.kind) {
    case 'percent':
      return t('supermarket.promotions.offer_percent', { percent: p.percent ?? '' });
    case 'amount':
      return t('supermarket.promotions.offer_amount', {
        amount: moneyText(p.amount ?? '0.00', me, locale),
      });
    case 'multibuy':
      return t('supermarket.promotions.offer_multibuy', {
        count: String(p.bundle_qty ?? 0),
        price: moneyText(p.bundle_price ?? '0.00', me, locale),
      });
    case 'buy_get':
      return t('supermarket.promotions.offer_buy_get', {
        buy: String(p.buy_qty ?? 0),
        get: String(p.get_qty ?? 0),
      });
  }
}

/** A local date-time input value ("2026-12-20T09:00") for an instant, in the store's time zone. */
function localInput(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** The instant a store-local "2026-12-20T09:00" stands for. */
function fromLocalInput(value: string, timeZone: string): string {
  const guess = new Date(`${value}:00Z`);
  const shown = localInput(guess.toISOString(), timeZone);
  const drift = Date.parse(`${shown}:00Z`) - guess.getTime();
  return new Date(guess.getTime() - drift).toISOString();
}

function PromotionDialog({
  t,
  me,
  locale,
  promotion,
  products,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly promotion: Promotion | null;
  readonly products: readonly CatalogueProduct[];
  readonly onClose: () => void;
  readonly onSaved: () => void;
}): React.JSX.Element {
  const tz = me.time_zone;
  const [name, setName] = useState(promotion?.name ?? '');
  const [kind, setKind] = useState<PromotionKind>(promotion?.kind ?? 'percent');
  const [percent, setPercent] = useState(promotion?.percent ?? '10');
  const [amount, setAmount] = useState(promotion?.amount ?? '');
  const [bundleQty, setBundleQty] = useState(String(promotion?.bundle_qty ?? 3));
  const [bundlePrice, setBundlePrice] = useState(promotion?.bundle_price ?? '');
  const [buyQty, setBuyQty] = useState(String(promotion?.buy_qty ?? 2));
  const [getQty, setGetQty] = useState(String(promotion?.get_qty ?? 1));
  const [chosen, setChosen] = useState<readonly string[]>(promotion?.product_ids ?? []);
  const [branches, setBranches] = useState<readonly string[]>(promotion?.branch_ids ?? []);
  const [startsAt, setStartsAt] = useState(
    localInput(promotion?.starts_at ?? new Date().toISOString(), tz),
  );
  const [endsAt, setEndsAt] = useState(promotion?.ends_at ? localInput(promotion.ends_at, tz) : '');
  const [days, setDays] = useState<readonly number[]>(promotion?.days ?? []);
  const [timeFrom, setTimeFrom] = useState(promotion?.time_from ?? '');
  const [timeTo, setTimeTo] = useState(promotion?.time_to ?? '');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = useMemo(
    () =>
      search.trim()
        ? searchCatalogue(products, search, 20)
            .filter((p) => !chosen.includes(p.id))
            .slice(0, 8)
        : [],
    [products, search, chosen],
  );
  const whole = (v: string, min: number): boolean => /^\d{1,3}$/.test(v) && Number(v) >= min;
  const offerOk =
    kind === 'percent'
      ? /^\d{1,2}(\.\d{1,2})?$/.test(percent) && Number(percent) >= 1
      : kind === 'amount'
        ? isMoneyText(amount) && Number(amount) > 0
        : kind === 'multibuy'
          ? whole(bundleQty, 2) && isMoneyText(bundlePrice)
          : whole(buyQty, 1) && whole(getQty, 1);
  const timeOk = (timeFrom === '') === (timeTo === '');
  const ok =
    name.trim().length >= 2 &&
    offerOk &&
    chosen.length > 0 &&
    startsAt !== '' &&
    timeOk &&
    (endsAt === '' || endsAt > startsAt);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const body: PromotionInput = {
      name: name.trim(),
      kind,
      percent: kind === 'percent' ? percent : null,
      amount: kind === 'amount' ? amount : null,
      bundle_qty: kind === 'multibuy' ? Number(bundleQty) : null,
      bundle_price: kind === 'multibuy' ? bundlePrice : null,
      buy_qty: kind === 'buy_get' ? Number(buyQty) : null,
      get_qty: kind === 'buy_get' ? Number(getQty) : null,
      product_ids: chosen,
      branch_ids: branches,
      days,
      time_from: timeFrom || null,
      time_to: timeTo || null,
      starts_at: fromLocalInput(startsAt, tz),
      ends_at: endsAt ? fromLocalInput(endsAt, tz) : null,
    };
    try {
      await savePromotion(locale, promotion?.id ?? null, body);
      onSaved();
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  const byId = new Map(products.map((p) => [p.id, p]));
  const weekday = (day: number): string =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, 0, 7 + day)),
    );
  return (
    <Modal
      open
      title={promotion ? t('supermarket.promotions.edit') : t('supermarket.promotions.new')}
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
        <Field label={t('supermarket.promotions.name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('supermarket.promotions.kind')}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as PromotionKind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`supermarket.promotions.kind_${k}`)}
              </option>
            ))}
          </Select>
        </Field>
        {kind === 'percent' ? (
          <Field label={t('supermarket.promotions.percent')}>
            <Input
              value={percent}
              dir="ltr"
              inputMode="decimal"
              onChange={(e) => setPercent(e.target.value.trim())}
            />
          </Field>
        ) : null}
        {kind === 'amount' ? (
          <Field label={t('supermarket.promotions.amount_off')}>
            <Input
              value={amount}
              dir="ltr"
              inputMode="decimal"
              onChange={(e) => setAmount(e.target.value.trim())}
            />
          </Field>
        ) : null}
        {kind === 'multibuy' ? (
          <div className="store-row">
            <Field label={t('supermarket.promotions.bundle_qty')}>
              <Input
                value={bundleQty}
                dir="ltr"
                inputMode="numeric"
                onChange={(e) => setBundleQty(e.target.value.trim())}
              />
            </Field>
            <Field label={t('supermarket.promotions.bundle_price')}>
              <Input
                value={bundlePrice}
                dir="ltr"
                inputMode="decimal"
                onChange={(e) => setBundlePrice(e.target.value.trim())}
              />
            </Field>
          </div>
        ) : null}
        {kind === 'buy_get' ? (
          <div className="store-row">
            <Field label={t('supermarket.promotions.buy_qty')}>
              <Input
                value={buyQty}
                dir="ltr"
                inputMode="numeric"
                onChange={(e) => setBuyQty(e.target.value.trim())}
              />
            </Field>
            <Field label={t('supermarket.promotions.get_qty')}>
              <Input
                value={getQty}
                dir="ltr"
                inputMode="numeric"
                onChange={(e) => setGetQty(e.target.value.trim())}
              />
            </Field>
          </div>
        ) : null}
        <Field
          label={t('supermarket.promotions.products')}
          helper={t('supermarket.promotions.products_help')}
        >
          <Input
            type="search"
            value={search}
            placeholder={t('supermarket.till.scan')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        {found.length > 0 ? (
          <ul className="store-picks">
            {found.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => {
                    setChosen((c) => [...c, p.id]);
                    setSearch('');
                  }}
                >
                  {productName(p, locale)} <small>{moneyText(p.price, me, locale)}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {chosen.length > 0 ? (
          <ul className="store-chips">
            {chosen.map((id) => {
              const p = byId.get(id);
              return (
                <li key={id}>
                  {p ? productName(p, locale) : '—'}
                  <button
                    type="button"
                    aria-label={t('supermarket.till.remove')}
                    onClick={() => setChosen((c) => c.filter((x) => x !== id))}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {me.branches.length > 1 ? (
          <fieldset className="store-checks">
            <legend>{t('supermarket.promotions.branches')}</legend>
            <small>{t('supermarket.promotions.branches_help')}</small>
            {me.branches.map((b) => (
              <label key={b.id}>
                <input
                  type="checkbox"
                  checked={branches.includes(b.id)}
                  onChange={(e) =>
                    setBranches((c) =>
                      e.target.checked ? [...c, b.id] : c.filter((x) => x !== b.id),
                    )
                  }
                />
                {b.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <div className="store-row">
          <Field label={t('supermarket.promotions.starts')}>
            <Input
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </Field>
          <Field
            label={t('supermarket.promotions.ends')}
            helper={t('supermarket.promotions.ends_help')}
          >
            <Input
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </Field>
        </div>
        <fieldset className="store-checks">
          <legend>{t('supermarket.promotions.days')}</legend>
          <small>{t('supermarket.promotions.days_help')}</small>
          {WEEK.map((d) => (
            <label key={d}>
              <input
                type="checkbox"
                checked={days.includes(d)}
                onChange={(e) =>
                  setDays((c) => (e.target.checked ? [...c, d] : c.filter((x) => x !== d)))
                }
              />
              {weekday(d)}
            </label>
          ))}
        </fieldset>
        <div className="store-row">
          <Field label={t('supermarket.promotions.from')}>
            <Input type="time" value={timeFrom} onChange={(e) => setTimeFrom(e.target.value)} />
          </Field>
          <Field
            label={t('supermarket.promotions.to')}
            helper={t('supermarket.promotions.hours_help')}
          >
            <Input type="time" value={timeTo} onChange={(e) => setTimeTo(e.target.value)} />
          </Field>
        </div>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
