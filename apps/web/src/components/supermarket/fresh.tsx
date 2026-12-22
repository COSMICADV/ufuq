'use client';

import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useMemo, useState } from 'react';

import {
  cancelPrice,
  createPrice,
  ean13Modules,
  expiryTone,
  labelsPrinted,
  loadFreshOptions,
  loadLabels,
  loadLots,
  loadPrices,
  MARKDOWN_PERCENTS,
  markDown,
  priceTone,
  writeOff,
  zonedInstant,
} from '../../lib/fresh';
import type { FreshOptions, LabelProduct, StockLot, StorePrice } from '../../lib/fresh';
import { fromMinor, isMoneyText, isQuantityText, minor } from '../../lib/supermarket';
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
  Textarea,
} from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import {
  moneyText,
  problemText,
  productName,
  quantityText,
  StoreGate,
  when,
} from './supermarket-parts';
import type { Surface } from './supermarket-parts';

const TABS = ['expiring', 'prices', 'labels'] as const;
type Tab = (typeof TABS)[number];

/** `/…/fresh` — lots near expiry (markdowns, write-offs), store prices and shelf labels. */
export function SupermarketFresh({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.fresh.title')}
      description={t('supermarket.fresh.help')}
      need={['fresh', 'prices']}
    >
      {(me) => <Fresh me={me} locale={locale} />}
    </StoreGate>
  );
}

function canPrice(me: SupermarketMe): boolean {
  return me.owner || me.actions.includes('prices');
}

function Fresh({
  me,
  locale,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadFreshOptions(locale, signal), [locale]);
  const options = useResource(load);
  // A shop that sells no food keeps prices and shelf labels, without lots and expiry.
  const tabs = TABS.filter((k) => k !== 'expiring' || me.actions.includes('fresh'));
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'prices');
  if (options.state.status === 'loading') return <LoadingState t={t} rows={6} />;
  if (options.state.status === 'error')
    return <ErrorState t={t} error={options.state.error} onRetry={options.reload} />;
  const o = options.state.value;
  return (
    <>
      <div className="store-tabs" role="tablist" aria-label={t('supermarket.fresh.title')}>
        {tabs.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {t(`supermarket.fresh.tab_${k}`)}
          </button>
        ))}
      </div>
      {tab === 'expiring' ? <Expiring t={t} me={me} locale={locale} options={o} /> : null}
      {tab === 'prices' ? <Prices t={t} me={me} locale={locale} options={o} /> : null}
      {tab === 'labels' ? <ShelfLabels t={t} me={me} locale={locale} options={o} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Lots near expiry
// ---------------------------------------------------------------------------

function Expiring({
  t,
  me,
  locale,
  options,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly options: FreshOptions;
}): React.JSX.Element {
  const [warehouseId, setWarehouseId] = useState('');
  const [all, setAll] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) =>
      loadLots(
        locale,
        { ...(warehouseId ? { warehouse_id: warehouseId } : {}), show: all ? 'all' : 'soon' },
        signal,
      ),
    [locale, warehouseId, all],
  );
  const lots = useResource(load);
  const [marking, setMarking] = useState<StockLot | null>(null);
  const [writing, setWriting] = useState<StockLot | null>(null);
  const replace = (lot: StockLot): void => {
    if (lots.state.status !== 'ready') return;
    lots.replace(lots.state.value.map((l) => (l.id === lot.id ? lot : l)));
  };
  return (
    <section className="store-card">
      <p className="store-muted">
        {t('supermarket.fresh.expiring_help', {
          days: String(options.settings.expiry_warning_days),
        })}
      </p>
      <div className="store-row">
        {options.warehouses.length > 1 ? (
          <Field label={t('supermarket.buying.warehouse')}>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">{t('supermarket.buying.all')}</option>
              {options.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {locale === 'ar' ? w.name_ar : w.name_en}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label={t('supermarket.fresh.show')}>
          <Select value={all ? 'all' : 'soon'} onChange={(e) => setAll(e.target.value === 'all')}>
            <option value="soon">{t('supermarket.fresh.show_soon')}</option>
            <option value="all">{t('supermarket.fresh.show_all')}</option>
          </Select>
        </Field>
      </div>
      {lots.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
      {lots.state.status === 'error' ? (
        <ErrorState t={t} error={lots.state.error} onRetry={lots.reload} />
      ) : null}
      {lots.state.status === 'ready' && lots.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.fresh.no_lots')}
          description={t('supermarket.fresh.no_lots_help')}
          action={null}
        />
      ) : null}
      {lots.state.status === 'ready' && lots.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.buying.product'),
            t('supermarket.fresh.expiry'),
            t('supermarket.fresh.remaining'),
            t('supermarket.fresh.price_now'),
            '',
          ]}
          rows={lots.state.value.map((lot) => [
            <Cell key="p" label={t('supermarket.buying.product')}>
              {productName(lot.product, locale)}
              <small dir="ltr"> {lot.product.sku}</small>
              {lot.lot_code ? (
                <small>
                  {' '}
                  · {t('supermarket.fresh.lot')} <span dir="ltr">{lot.lot_code}</span>
                </small>
              ) : null}
              {options.warehouses.length > 1 ? (
                <small> · {locale === 'ar' ? lot.warehouse.name_ar : lot.warehouse.name_en}</small>
              ) : null}
            </Cell>,
            <Cell key="e" label={t('supermarket.fresh.expiry')}>
              {formatDate(new Date(`${lot.expiry_date}T12:00:00Z`), { locale, timeZone: 'UTC' })}{' '}
              <Badge tone={expiryTone(lot.state)}>
                {lot.state === 'expired'
                  ? t('supermarket.fresh.expired')
                  : lot.days_left === 0
                    ? t('supermarket.fresh.today')
                    : lot.days_left === 1
                      ? t('supermarket.fresh.one_day_left')
                      : t('supermarket.fresh.days_left', { days: String(lot.days_left) })}
              </Badge>
            </Cell>,
            <Cell key="r" label={t('supermarket.fresh.remaining')}>
              <span className="store-num">
                {quantityText(lot.remaining, locale)} {lot.product.unit}
              </span>
            </Cell>,
            <Cell key="m" label={t('supermarket.fresh.price_now')}>
              {lot.markdown ? (
                <>
                  <span className="store-num">{moneyText(lot.markdown.price, me, locale)}</span>{' '}
                  <Badge tone="success">{t('supermarket.fresh.marked_down')}</Badge>
                </>
              ) : lot.price ? (
                <span className="store-num">{moneyText(lot.price, me, locale)}</span>
              ) : (
                '—'
              )}
            </Cell>,
            <div key="a" className="store-row">
              {lot.state !== 'expired' && lot.price ? (
                <Button variant="secondary" size="sm" onClick={() => setMarking(lot)}>
                  {t('supermarket.fresh.mark_down')}
                </Button>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => setWriting(lot)}>
                {t('supermarket.fresh.write_off')}
              </Button>
            </div>,
          ])}
        />
      ) : null}
      {marking ? (
        <MarkdownDialog
          t={t}
          me={me}
          locale={locale}
          lot={marking}
          onClose={() => setMarking(null)}
          onDone={(lot) => {
            replace(lot);
            setMarking(null);
          }}
        />
      ) : null}
      {writing ? (
        <WriteOffDialog
          t={t}
          locale={locale}
          lot={writing}
          onClose={() => setWriting(null)}
          onDone={(lot) => {
            replace(lot);
            setWriting(null);
            lots.reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** The price a percentage off leaves, to the piastre (as the server works it out). */
function percentOff(price: string, percent: number): string {
  const value = minor(price) * BigInt(100 - percent);
  const q = value / 100n;
  return fromMinor((value % 100n) * 2n >= 100n ? q + 1n : q);
}

function MarkdownDialog({
  t,
  me,
  locale,
  lot,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly lot: StockLot;
  readonly onClose: () => void;
  readonly onDone: (lot: StockLot) => void;
}): React.JSX.Element {
  const [percent, setPercent] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A markdown is taken off the price before any markdown.
  const before = lot.markdown ? null : lot.price;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(await markDown(locale, lot.id, percent));
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.fresh.mark_down_title', { product: productName(lot.product, locale) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit()}>
            {t('supermarket.fresh.mark_down')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">
          {t('supermarket.fresh.mark_down_help', {
            date: formatDate(new Date(`${lot.expiry_date}T12:00:00Z`), { locale, timeZone: 'UTC' }),
          })}
        </p>
        <Field label={t('supermarket.fresh.percent_off')}>
          <Select value={String(percent)} onChange={(e) => setPercent(Number(e.target.value))}>
            {MARKDOWN_PERCENTS.map((p) => (
              <option key={p} value={p}>
                {t('supermarket.fresh.percent', { percent: String(p) })}
              </option>
            ))}
          </Select>
        </Field>
        {before ? (
          <p>
            {t('supermarket.fresh.new_price', {
              before: moneyText(before, me, locale),
              after: moneyText(percentOff(before, percent), me, locale),
            })}
          </p>
        ) : (
          <p className="store-muted">{t('supermarket.fresh.replaces_markdown')}</p>
        )}
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function WriteOffDialog({
  t,
  locale,
  lot,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly lot: StockLot;
  readonly onClose: () => void;
  readonly onDone: (lot: StockLot) => void;
}): React.JSX.Element {
  const [quantity, setQuantity] = useState(lot.remaining.replace(/\.?0+$/, ''));
  const [reason, setReason] = useState<'expired' | 'damaged' | 'other'>(
    lot.state === 'expired' ? 'expired' : 'damaged',
  );
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = isQuantityText(quantity) && (reason !== 'other' || note.trim().length >= 2);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await writeOff(locale, lot.id, {
          quantity,
          reason,
          note: note.trim() || null,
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
      title={t('supermarket.fresh.write_off_title', { product: productName(lot.product, locale) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button variant="destructive" loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.fresh.write_off')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.fresh.write_off_help')}</p>
        <Field
          label={t('supermarket.fresh.quantity_of', {
            remaining: quantityText(lot.remaining, locale),
            unit: lot.product.unit,
          })}
        >
          <Input
            value={quantity}
            dir="ltr"
            inputMode="decimal"
            onChange={(e) => setQuantity(e.target.value.trim())}
          />
        </Field>
        <Field label={t('supermarket.fresh.reason')}>
          <Select
            value={reason}
            onChange={(e) => setReason(e.target.value as 'expired' | 'damaged' | 'other')}
          >
            <option value="expired">{t('supermarket.fresh.reason_expired')}</option>
            <option value="damaged">{t('supermarket.fresh.reason_damaged')}</option>
            <option value="other">{t('supermarket.fresh.reason_other')}</option>
          </Select>
        </Field>
        <Field label={t('supermarket.buying.note')}>
          <Textarea value={note} rows={2} onChange={(e) => setNote(e.target.value)} />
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

// ---------------------------------------------------------------------------
// Store prices
// ---------------------------------------------------------------------------

function Prices({
  t,
  me,
  locale,
  options,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly options: FreshOptions;
}): React.JSX.Element {
  const [history, setHistory] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) => loadPrices(locale, { history: history ? 'true' : 'false' }, signal),
    [locale, history],
  );
  const prices = useResource(load);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = canPrice(me);
  const cancel = async (row: StorePrice): Promise<void> => {
    setBusy(row.id);
    setError(null);
    try {
      await cancelPrice(locale, row.id);
      prices.reload();
    } catch (failure) {
      setError(problemText(t, failure, locale));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.fresh.prices_help')}</p>
      <div className="store-row">
        <Field label={t('supermarket.fresh.show')}>
          <Select
            value={history ? 'all' : 'current'}
            onChange={(e) => setHistory(e.target.value === 'all')}
          >
            <option value="current">{t('supermarket.fresh.current_prices')}</option>
            <option value="all">{t('supermarket.fresh.price_history')}</option>
          </Select>
        </Field>
        {editable ? (
          <Button onClick={() => setAdding(true)}>{t('supermarket.fresh.new_price_button')}</Button>
        ) : null}
      </div>
      {error ? (
        <p className="store-failure" role="alert">
          {error}
        </p>
      ) : null}
      {prices.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
      {prices.state.status === 'error' ? (
        <ErrorState t={t} error={prices.state.error} onRetry={prices.reload} />
      ) : null}
      {prices.state.status === 'ready' && prices.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.fresh.no_prices')}
          description={t('supermarket.fresh.no_prices_help')}
          action={null}
        />
      ) : null}
      {prices.state.status === 'ready' && prices.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.buying.product'),
            t('supermarket.fresh.where'),
            t('supermarket.fresh.price'),
            t('supermarket.fresh.from_until'),
            t('supermarket.buying.status'),
            '',
          ]}
          rows={prices.state.value.map((row) => [
            <Cell key="p" label={t('supermarket.buying.product')}>
              {productName(row.product, locale)}
              <small dir="ltr"> {row.product.sku}</small>
              {row.kind === 'markdown' ? (
                <Badge tone="success">{t('supermarket.fresh.markdown')}</Badge>
              ) : null}
            </Cell>,
            <Cell key="b" label={t('supermarket.fresh.where')}>
              {row.branch ? row.branch.name : t('supermarket.fresh.all_branches')}
            </Cell>,
            <Cell key="v" label={t('supermarket.fresh.price')}>
              <span className="store-num">{moneyText(row.price, me, locale)}</span>{' '}
              <small className="store-muted">
                {t('supermarket.fresh.own_price', { price: moneyText(row.base_price, me, locale) })}
              </small>
            </Cell>,
            <Cell key="w" label={t('supermarket.fresh.from_until')}>
              {when(row.starts_at, me, locale)}
              {row.ends_at ? ` → ${when(row.ends_at, me, locale)}` : ''}
            </Cell>,
            <Cell key="s" label={t('supermarket.buying.status')}>
              <Badge tone={priceTone(row.status)}>
                {t(`supermarket.fresh.status_${row.status}`)}
              </Badge>
            </Cell>,
            (row.status === 'scheduled' || row.status === 'active') &&
            (row.kind === 'markdown' || editable) ? (
              <Button
                key="c"
                variant="secondary"
                size="sm"
                loading={busy === row.id}
                onClick={() => void cancel(row)}
              >
                {row.status === 'active'
                  ? t('supermarket.fresh.stop_price')
                  : t('supermarket.fresh.cancel_price')}
              </Button>
            ) : (
              <span key="c" />
            ),
          ])}
        />
      ) : null}
      {adding ? (
        <PriceDialog
          t={t}
          me={me}
          locale={locale}
          options={options}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            prices.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function PriceDialog({
  t,
  me,
  locale,
  options,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly options: FreshOptions;
  readonly onClose: () => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [search, setSearch] = useState('');
  const [productId, setProductId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [price, setPrice] = useState('');
  const [later, setLater] = useState(false);
  const [startDate, setStartDate] = useState(options.today);
  const [startTime, setStartTime] = useState('08:00');
  const [ends, setEnds] = useState(false);
  const [endDate, setEndDate] = useState(options.today);
  const [endTime, setEndTime] = useState('23:59');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = words.length
      ? options.products.filter((p) =>
          words.every((w) => `${p.name_ar} ${p.name_en} ${p.sku}`.toLowerCase().includes(w)),
        )
      : options.products;
    return list.slice(0, 50);
  }, [options.products, search]);
  const product = options.products.find((p) => p.id === productId) ?? null;
  const ok = product !== null && isMoneyText(price);
  const submit = async (): Promise<void> => {
    if (!product) return;
    setBusy(true);
    setError(null);
    try {
      await createPrice(locale, {
        product_id: product.id,
        branch_id: branchId || null,
        price: fromMinor(minor(price)),
        ...(later ? { starts_at: zonedInstant(startDate, startTime, me.time_zone) } : {}),
        ends_at: ends ? zonedInstant(endDate, endTime, me.time_zone) : null,
        note: note.trim() || null,
      });
      onDone();
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.fresh.new_price_button')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {later ? t('supermarket.fresh.schedule') : t('supermarket.fresh.set_now')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <Field label={t('supermarket.buying.product')}>
          <Input
            type="search"
            value={search}
            placeholder={t('supermarket.products.search')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        <Select
          value={productId}
          aria-label={t('supermarket.buying.product')}
          onChange={(e) => setProductId(e.target.value)}
        >
          <option value="">{t('supermarket.buying.pick_product')}</option>
          {matches.map((p) => (
            <option key={p.id} value={p.id}>
              {productName(p, locale)} · {p.sku} · {moneyText(p.price, me, locale)}
            </option>
          ))}
        </Select>
        <Field label={t('supermarket.fresh.where')}>
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">{t('supermarket.fresh.all_branches')}</option>
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={
            product
              ? t('supermarket.fresh.price_was', { price: moneyText(product.price, me, locale) })
              : t('supermarket.fresh.price')
          }
        >
          <Input
            value={price}
            dir="ltr"
            inputMode="decimal"
            onChange={(e) => setPrice(e.target.value.trim())}
          />
        </Field>
        <Field label={t('supermarket.fresh.starts')}>
          <Select
            value={later ? 'later' : 'now'}
            onChange={(e) => setLater(e.target.value === 'later')}
          >
            <option value="now">{t('supermarket.fresh.starts_now')}</option>
            <option value="later">{t('supermarket.fresh.starts_later')}</option>
          </Select>
        </Field>
        {later ? (
          <div className="store-row">
            <Input
              type="date"
              value={startDate}
              aria-label={t('supermarket.fresh.start_date')}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <Input
              type="time"
              value={startTime}
              aria-label={t('supermarket.fresh.start_time')}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </div>
        ) : null}
        <Field label={t('supermarket.fresh.ends')}>
          <Select value={ends ? 'yes' : 'no'} onChange={(e) => setEnds(e.target.value === 'yes')}>
            <option value="no">{t('supermarket.fresh.ends_never')}</option>
            <option value="yes">{t('supermarket.fresh.ends_on')}</option>
          </Select>
        </Field>
        {ends ? (
          <div className="store-row">
            <Input
              type="date"
              value={endDate}
              aria-label={t('supermarket.fresh.end_date')}
              onChange={(e) => setEndDate(e.target.value)}
            />
            <Input
              type="time"
              value={endTime}
              aria-label={t('supermarket.fresh.end_time')}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </div>
        ) : null}
        <Field label={t('supermarket.buying.note')}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p className="store-muted">{t('supermarket.fresh.price_rule')}</p>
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
// Shelf labels
// ---------------------------------------------------------------------------

function ShelfLabels({
  t,
  me,
  locale,
  options,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly options: FreshOptions;
}): React.JSX.Element {
  const [branchId, setBranchId] = useState(options.branches[0]?.id ?? '');
  const [date, setDate] = useState(options.today);
  const [changedOnly, setChangedOnly] = useState(true);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      loadLabels(locale, { ...(branchId ? { branch_id: branchId } : {}), date }, signal),
    [locale, branchId, date],
  );
  const labels = useResource(load);
  if (labels.state.status === 'loading') return <LoadingState t={t} rows={5} />;
  if (labels.state.status === 'error')
    return <ErrorState t={t} error={labels.state.error} onRetry={labels.reload} />;
  const data = labels.state.value;
  const words = search.trim().toLowerCase();
  const shown = data.products
    .filter((p) => !changedOnly || p.changed)
    .filter((p) => !words || `${p.name_ar} ${p.name_en} ${p.sku}`.toLowerCase().includes(words))
    .slice(0, 300);
  // By default every changed product is picked.
  const chosen = picked ?? new Set(data.products.filter((p) => p.changed).map((p) => p.id));
  const toPrint = data.products.filter((p) => chosen.has(p.id));
  const toggle = (id: string): void => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const print = (): void => {
    document.body.classList.add('store-labels-printing');
    const done = (): void => {
      document.body.classList.remove('store-labels-printing');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
    void labelsPrinted(locale, {
      branch_id: data.branch.id,
      product_ids: toPrint.map((p) => p.id),
    });
  };
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.fresh.labels_help')}</p>
      <div className="store-row">
        {options.branches.length > 1 ? (
          <Field label={t('supermarket.fresh.branch')}>
            <Select
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                setPicked(null);
              }}
            >
              {options.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label={t('supermarket.fresh.prices_on')}>
          <Input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setPicked(null);
            }}
          />
        </Field>
        <Field label={t('supermarket.fresh.show')}>
          <Select
            value={changedOnly ? 'changed' : 'all'}
            onChange={(e) => setChangedOnly(e.target.value === 'changed')}
          >
            <option value="changed">{t('supermarket.fresh.changed_only')}</option>
            <option value="all">{t('supermarket.fresh.all_products')}</option>
          </Select>
        </Field>
        {!changedOnly ? (
          <Input
            type="search"
            value={search}
            placeholder={t('supermarket.products.search')}
            aria-label={t('supermarket.products.search')}
            onChange={(e) => setSearch(e.target.value)}
          />
        ) : null}
      </div>
      {shown.length === 0 ? (
        <EmptyState
          title={t('supermarket.fresh.no_changes')}
          description={t('supermarket.fresh.no_changes_help')}
          action={null}
        />
      ) : (
        <ul className="store-label-picks">
          {shown.map((p) => (
            <li key={p.id}>
              <label>
                <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} />
                <span>{productName(p, locale)}</span>
                <small dir="ltr">{p.sku}</small>
                <strong className="store-num">{moneyText(p.price, me, locale)}</strong>
                {p.changed ? <Badge tone="warning">{t('supermarket.fresh.changed')}</Badge> : null}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="store-row">
        <Button disabled={toPrint.length === 0} onClick={print}>
          {toPrint.length === 1
            ? t('supermarket.fresh.print_one_label')
            : t('supermarket.fresh.print_labels', { count: String(toPrint.length) })}
        </Button>
      </div>
      {toPrint.length > 0 ? (
        <div className="shelf-sheet" aria-label={t('supermarket.fresh.preview')}>
          {toPrint.map((p) => (
            <ShelfLabel key={p.id} t={t} me={me} locale={locale} product={p} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ShelfLabel({
  t,
  me,
  locale,
  product,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly product: LabelProduct;
}): React.JSX.Element {
  const bars = product.barcode ? ean13Modules(product.barcode) : null;
  const reduced = product.source === 'markdown' && product.price !== product.base_price;
  return (
    <article className="shelf-label">
      <h3>{productName(product, locale)}</h3>
      <p className="shelf-label__price">
        {moneyText(product.price, me, locale)}
        <small> / {product.sold_by_weight ? t('supermarket.fresh.per_kg') : product.unit}</small>
      </p>
      {reduced ? (
        <p className="shelf-label__was">
          {t('supermarket.fresh.was', { price: moneyText(product.base_price, me, locale) })}
        </p>
      ) : null}
      {bars ? (
        <svg
          className="shelf-label__bars"
          viewBox={`0 0 ${String(bars.length)} 30`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {[...bars].map((bit, i) =>
            bit === '1' ? <rect key={i} x={i} y={0} width={1} height={30} /> : null,
          )}
        </svg>
      ) : null}
      <p className="shelf-label__code" dir="ltr">
        {product.barcode ?? product.sku}
      </p>
    </article>
  );
}
