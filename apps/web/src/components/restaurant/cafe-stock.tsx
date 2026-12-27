'use client';

import { createTranslator, formatDateTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useMemo, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import {
  changeCost,
  isCost,
  isQuantity,
  loadBatches,
  loadCostChanges,
  loadStockOnDay,
  loadCosts,
  loadCounts,
  loadPrepRecipes,
  loadStockProducts,
  loadWaste,
  logWaste,
  makeBatch,
  savePrepRecipe,
  saveCount,
  WASTE_REASONS,
} from '../../lib/cafe';
import type { PrepRecipe, ProductRef, StockProduct, WasteReason } from '../../lib/cafe';
import { newClientKey } from '../../lib/restaurant';
import type { RestaurantMe } from '../../lib/restaurant';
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

import {
  BranchPicker,
  canDo,
  clock,
  money,
  RestaurantGate,
  useWorkBranch,
} from './restaurant-parts';
import type { Surface } from './restaurant-parts';

type Tab = 'waste' | 'batches' | 'count' | 'levels' | 'costs' | 'recipes';

/** `/…/bar-stock` — waste, batch prep, counts and the cost of each drink. */
export function CafeStock({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.stock.title')}
      description={t('restaurant.stock.help')}
      need={['stock.waste', 'stock.batch', 'stock.count']}
      wide
    >
      {(me) => <Screen t={t} locale={locale} me={me} />}
    </RestaurantGate>
  );
}

function Screen({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [branch, chooseBranch] = useWorkBranch(me);
  const tabs: Tab[] = [
    ...(canDo(me, 'stock.waste') ? (['waste'] as const) : []),
    ...(canDo(me, 'stock.batch') ? (['batches'] as const) : []),
    ...(canDo(me, 'stock.count') ? (['count'] as const) : []),
    ...(me.owner ? (['levels', 'costs', 'recipes'] as const) : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'waste');
  const branchId = branch?.id ?? null;
  const productsLoad = useCallback(
    (signal: AbortSignal) => loadStockProducts(locale, branchId, signal),
    [locale, branchId],
  );
  const products = useResource(productsLoad);
  return (
    <div className="cafe-stock">
      <div className="cafe-stock__bar">
        <BranchPicker t={t} me={me} branch={branch} onChange={chooseBranch} />
        <div className="restaurant-tabs" role="tablist" aria-label={t('restaurant.stock.title')}>
          {tabs.map((x) => (
            <button
              key={x}
              type="button"
              role="tab"
              aria-selected={tab === x}
              className="restaurant-chip"
              onClick={() => setTab(x)}
            >
              {t(`restaurant.stock.tab_${x}`)}
            </button>
          ))}
        </div>
      </div>
      {tab !== 'costs' &&
      tab !== 'recipes' &&
      tab !== 'levels' &&
      products.state.status === 'error' ? (
        products.state.error instanceof ApiError &&
        products.state.error.fields.branch?.includes('warehouse_required') ? (
          <EmptyState
            title={t('restaurant.stock.no_store')}
            description={t('restaurant.stock.no_store_help')}
            action={null}
          />
        ) : (
          <ErrorState t={t} error={products.state.error} onRetry={products.reload} />
        )
      ) : null}
      {tab !== 'costs' &&
      tab !== 'recipes' &&
      tab !== 'levels' &&
      products.state.status === 'loading' ? (
        <LoadingState t={t} rows={4} />
      ) : null}
      {products.state.status === 'ready' && branchId ? (
        <>
          {tab === 'waste' ? (
            <Waste
              t={t}
              locale={locale}
              me={me}
              branchId={branchId}
              products={products.state.value}
              onMoved={products.reload}
            />
          ) : null}
          {tab === 'batches' ? (
            <Batches t={t} locale={locale} me={me} branchId={branchId} onMoved={products.reload} />
          ) : null}
          {tab === 'count' ? (
            <Count
              t={t}
              locale={locale}
              me={me}
              branchId={branchId}
              products={products.state.value}
              onMoved={products.reload}
            />
          ) : null}
        </>
      ) : null}
      {tab === 'levels' ? <Levels t={t} locale={locale} me={me} branchId={branchId} /> : null}
      {tab === 'costs' ? <Costs t={t} locale={locale} me={me} branchId={branchId} /> : null}
      {tab === 'recipes' ? <Recipes t={t} locale={locale} me={me} /> : null}
    </div>
  );
}

function name(p: { readonly name_ar: string; readonly name_en: string }, locale: Locale): string {
  return locale === 'ar' ? p.name_ar : p.name_en;
}

/** Trailing zeros off a quantity for reading: "0.500" → "0.5". */
function qty(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

function today(me: RestaurantMe): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: me.time_zone }).format(new Date());
}

function Waste({
  t,
  locale,
  me,
  branchId,
  products,
  onMoved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
  readonly products: readonly StockProduct[];
  readonly onMoved: () => void;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadWaste(locale, branchId, null, signal),
    [locale, branchId],
  );
  const list = useResource(load);
  const [productId, setProductId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<WasteReason>('spilled');
  const [note, setNote] = useState('');
  const [key, setKey] = useState(newClientKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const product = products.find((p) => p.id === productId);
  const submit = async (): Promise<void> => {
    if (!productId || !isQuantity(amount)) {
      setError(t('restaurant.cafe.quantity_invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await logWaste(locale, {
        client_key: key,
        branch_id: branchId,
        product_id: productId,
        quantity: amount.trim(),
        reason,
        note: note.trim() || null,
      });
      setKey(newClientKey());
      setAmount('');
      setNote('');
      list.reload();
      onMoved();
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.code === 'STOCK_INSUFFICIENT'
          ? t('restaurant.stock.not_enough')
          : t('restaurant.save_failed'),
      );
    }
    setBusy(false);
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.stock.log_waste')}</h2>
      <form
        className="cafe-form-row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('restaurant.cafe.product')}>
          <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">{t('restaurant.cafe.pick_product')}</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {name(p, locale)} ({p.unit})
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t('restaurant.cafe.quantity')}
          {...(product
            ? {
                helper: t('restaurant.stock.in_stock', {
                  quantity: qty(product.quantity),
                  unit: product.unit,
                }),
              }
            : {})}
        >
          <Input
            value={amount}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label={t('restaurant.stock.reason')}>
          <Select value={reason} onChange={(e) => setReason(e.target.value as WasteReason)}>
            {WASTE_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`restaurant.stock.reason_${r}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('restaurant.stock.note')}>
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Button type="submit" loading={busy}>
          {t('restaurant.stock.log')}
        </Button>
      </form>
      {error ? (
        <p className="pos__failure" role="alert">
          {error}
        </p>
      ) : null}
      <h3>{t('restaurant.stock.today')}</h3>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={2} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <p className="restaurant-empty">{t('restaurant.stock.no_waste')}</p>
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('restaurant.stock.time'),
            t('restaurant.cafe.product'),
            t('restaurant.cafe.quantity'),
            t('restaurant.stock.reason'),
            ...(me.owner ? [t('restaurant.stock.cost')] : []),
            t('restaurant.stock.by'),
          ]}
          rows={list.state.value.map((w) => [
            <Cell key="t" label={t('restaurant.stock.time')}>
              {clock(w.at, locale)}
            </Cell>,
            <Cell key="p" label={t('restaurant.cafe.product')}>
              {name(w.product, locale)}
            </Cell>,
            <Cell key="q" label={t('restaurant.cafe.quantity')}>
              <span dir="ltr">
                {qty(w.quantity)} {w.product.unit}
              </span>
            </Cell>,
            <Cell key="r" label={t('restaurant.stock.reason')}>
              {t(`restaurant.stock.reason_${w.reason}`)}
              {w.note ? <small> · {w.note}</small> : null}
            </Cell>,
            ...(me.owner
              ? [
                  <Cell key="c" label={t('restaurant.stock.cost')}>
                    {money(w.cost ?? '0.00', me, locale)}
                  </Cell>,
                ]
              : []),
            <Cell key="b" label={t('restaurant.stock.by')}>
              {w.by}
            </Cell>,
          ])}
        />
      ) : null}
    </section>
  );
}

function Batches({
  t,
  locale,
  me,
  branchId,
  onMoved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
  readonly onMoved: () => void;
}): React.JSX.Element {
  const recipesLoad = useCallback(
    (signal: AbortSignal) => loadPrepRecipes(locale, signal),
    [locale],
  );
  const recipes = useResource(recipesLoad);
  const load = useCallback(
    (signal: AbortSignal) => loadBatches(locale, branchId, null, signal),
    [locale, branchId],
  );
  const list = useResource(load);
  const [recipeId, setRecipeId] = useState('');
  const [count, setCount] = useState('1');
  const [key, setKey] = useState(newClientKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open =
    recipes.state.status === 'ready' ? recipes.state.value.filter((r) => !r.archived) : [];
  const recipe = open.find((r) => r.id === recipeId);
  const submit = async (): Promise<void> => {
    if (!recipeId || !isQuantity(count)) {
      setError(t('restaurant.cafe.quantity_invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await makeBatch(locale, {
        client_key: key,
        branch_id: branchId,
        recipe_id: recipeId,
        batches: count.trim(),
      });
      setKey(newClientKey());
      list.reload();
      onMoved();
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.code === 'STOCK_INSUFFICIENT'
          ? t('restaurant.stock.not_enough')
          : t('restaurant.save_failed'),
      );
    }
    setBusy(false);
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.stock.make_batch')}</h2>
      {recipes.state.status === 'ready' && open.length === 0 ? (
        <p className="restaurant-empty">
          {me.owner ? t('restaurant.stock.no_recipes_owner') : t('restaurant.stock.no_recipes')}
        </p>
      ) : (
        <form
          className="cafe-form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label={t('restaurant.stock.recipe')}>
            <Select value={recipeId} onChange={(e) => setRecipeId(e.target.value)}>
              <option value="">{t('restaurant.stock.pick_recipe')}</option>
              {open.map((r) => (
                <option key={r.id} value={r.id}>
                  {name(r.product, locale)}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('restaurant.stock.batches')}
            {...(recipe
              ? {
                  helper: t('restaurant.stock.batch_makes', {
                    quantity: qty(recipe.yield),
                    unit: recipe.product.unit,
                  }),
                }
              : {})}
          >
            <Input
              value={count}
              inputMode="decimal"
              dir="ltr"
              onChange={(e) => setCount(e.target.value)}
            />
          </Field>
          <Button type="submit" loading={busy}>
            {t('restaurant.stock.make')}
          </Button>
        </form>
      )}
      {recipe ? (
        <p className="medical-muted">
          {t('restaurant.stock.uses', {
            list: recipe.lines
              .map((l) => `${qty(l.quantity)} ${l.product.unit} ${name(l.product, locale)}`)
              .join(' · '),
          })}
        </p>
      ) : null}
      {error ? (
        <p className="pos__failure" role="alert">
          {error}
        </p>
      ) : null}
      <h3>{t('restaurant.stock.today')}</h3>
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <p className="restaurant-empty">{t('restaurant.stock.no_batches')}</p>
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <ul className="cafe-list">
          {list.state.value.map((b) => (
            <li key={b.id}>
              <span>{clock(b.at, locale)}</span>
              <strong>{name(b.product, locale)}</strong>
              <span dir="ltr">
                {qty(b.made)} {b.product.unit}
              </span>
              {b.cost ? <small>{money(b.cost, me, locale)}</small> : null}
              <small>{b.by}</small>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Count({
  t,
  locale,
  me,
  branchId,
  products,
  onMoved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string;
  readonly products: readonly StockProduct[];
  readonly onMoved: () => void;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadCounts(locale, branchId, signal),
    [locale, branchId],
  );
  const history = useResource(load);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Readonly<Record<string, string>>>({});
  const [key, setKey] = useState(newClientKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return products.filter(
      (p) =>
        q === '' ||
        p.name_en.toLocaleLowerCase().includes(q) ||
        p.name_ar.includes(q) ||
        p.sku.toLocaleLowerCase().includes(q),
    );
  }, [products, search]);
  const entered = Object.entries(found).filter(([, v]) => v.trim() !== '');
  const submit = async (): Promise<void> => {
    if (entered.length === 0) return;
    if (entered.some(([, v]) => !isQuantity(v, true))) {
      setError(t('restaurant.cafe.quantity_invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveCount(locale, {
        client_key: key,
        branch_id: branchId,
        lines: entered.map(([productId, counted]) => ({
          product_id: productId,
          counted: counted.trim(),
        })),
      });
      setKey(newClientKey());
      setFound({});
      history.reload();
      onMoved();
    } catch {
      setError(t('restaurant.save_failed'));
    }
    setBusy(false);
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.stock.count_title')}</h2>
      <p className="medical-muted">{t('restaurant.stock.count_help')}</p>
      <Input
        type="search"
        value={search}
        placeholder={t('restaurant.stock.search')}
        aria-label={t('restaurant.stock.search')}
        onChange={(e) => setSearch(e.target.value)}
      />
      <ul className="cafe-count">
        {shown.map((p) => (
          <li key={p.id}>
            <span>
              <strong>{name(p, locale)}</strong>
              <small dir="ltr">
                {t('restaurant.stock.books_say', { quantity: qty(p.quantity), unit: p.unit })}
              </small>
            </span>
            <Input
              value={found[p.id] ?? ''}
              inputMode="decimal"
              dir="ltr"
              aria-label={t('restaurant.stock.found', { name: name(p, locale) })}
              placeholder={qty(p.quantity)}
              onChange={(e) => setFound((current) => ({ ...current, [p.id]: e.target.value }))}
            />
          </li>
        ))}
      </ul>
      {error ? (
        <p className="pos__failure" role="alert">
          {error}
        </p>
      ) : null}
      <Button loading={busy} disabled={entered.length === 0} onClick={() => void submit()}>
        {t('restaurant.stock.save_count', { count: String(entered.length) })}
      </Button>
      <h3>{t('restaurant.stock.past_counts')}</h3>
      {history.state.status === 'ready' && history.state.value.length === 0 ? (
        <p className="restaurant-empty">{t('restaurant.stock.no_counts')}</p>
      ) : null}
      {history.state.status === 'ready'
        ? history.state.value.map((c) => (
            <details key={c.id} className="cafe-count-past">
              <summary>
                <span>
                  {new Date(c.at).toLocaleString(locale, {
                    timeZone: me.time_zone,
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </span>
                <span>{c.by}</span>
                <Badge tone={c.gap_value.startsWith('-') ? 'danger' : 'success'}>
                  {money(c.gap_value, me, locale)}
                </Badge>
              </summary>
              <ul>
                {c.lines
                  .filter((l) => l.gap !== '0.000')
                  .map((l) => (
                    <li key={l.product.id}>
                      {name(l.product, locale)}{' '}
                      <span dir="ltr">
                        {qty(l.expected)} → {qty(l.counted)} {l.product.unit}
                      </span>{' '}
                      <strong>{money(l.value, me, locale)}</strong>
                    </li>
                  ))}
              </ul>
            </details>
          ))
        : null}
    </section>
  );
}

/**
 * What the branch held at the end of any past day (from the ledger), next to
 * what it holds now; and the owner's cost changes, each with its reason.
 */
function Levels({
  t,
  locale,
  me,
  branchId,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string | null;
}): React.JSX.Element {
  const [date, setDate] = useState(today(me));
  const [changing, setChanging] = useState<{ product: ProductRef; cost: string } | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => loadStockOnDay(locale, branchId, date, signal),
    [locale, branchId, date],
  );
  const levels = useResource(load);
  const loadChanges = useCallback(
    (signal: AbortSignal) => loadCostChanges(locale, branchId, signal),
    [locale, branchId],
  );
  const changes = useResource(loadChanges);
  const isToday = date === today(me);
  return (
    <>
      <section className="restaurant-card">
        <h2>{t('restaurant.stock.levels_title')}</h2>
        <p className="medical-muted">{t('restaurant.stock.levels_help')}</p>
        <div className="cafe-form-row">
          <Field label={t('restaurant.stock.on_day')}>
            <Input
              type="date"
              value={date}
              max={today(me)}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
          </Field>
        </div>
        {levels.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
        {levels.state.status === 'error' ? (
          levels.state.error instanceof ApiError &&
          levels.state.error.fields.branch?.includes('warehouse_required') ? (
            <EmptyState
              title={t('restaurant.stock.no_store')}
              description={t('restaurant.stock.no_store_help')}
              action={null}
            />
          ) : (
            <ErrorState t={t} error={levels.state.error} onRetry={levels.reload} />
          )
        ) : null}
        {levels.state.status === 'ready' ? (
          levels.state.value.items.length === 0 ? (
            <p className="restaurant-empty">{t('restaurant.stock.levels_none')}</p>
          ) : (
            <DataTable
              headers={[
                t('restaurant.stock.item'),
                isToday ? t('restaurant.stock.held_now') : t('restaurant.stock.held_then'),
                ...(isToday ? [] : [t('restaurant.stock.held_now')]),
                t('restaurant.stock.cost_now'),
                '',
              ]}
              rows={levels.state.value.items.map((i) => [
                <Cell key="n" label={t('restaurant.stock.item')}>
                  {name(i.product, locale)} <small>({i.product.unit})</small>
                </Cell>,
                <Cell
                  key="q"
                  label={isToday ? t('restaurant.stock.held_now') : t('restaurant.stock.held_then')}
                >
                  {qty(i.quantity)}
                </Cell>,
                ...(isToday
                  ? []
                  : [
                      <Cell key="n2" label={t('restaurant.stock.held_now')}>
                        {qty(i.quantity_now)}
                      </Cell>,
                    ]),
                <Cell key="c" label={t('restaurant.stock.cost_now')}>
                  {money(i.unit_cost, me, locale)}
                </Cell>,
                <Button
                  key="b"
                  size="sm"
                  variant="secondary"
                  onClick={() => setChanging({ product: i.product, cost: i.unit_cost })}
                >
                  {t('restaurant.stock.change_cost')}
                </Button>,
              ])}
            />
          )
        ) : null}
      </section>
      <section className="restaurant-card">
        <h2>{t('restaurant.stock.changes_title')}</h2>
        {changes.state.status === 'loading' ? <LoadingState t={t} rows={3} /> : null}
        {changes.state.status === 'error' ? (
          <ErrorState t={t} error={changes.state.error} onRetry={changes.reload} />
        ) : null}
        {changes.state.status === 'ready' ? (
          changes.state.value.length === 0 ? (
            <p className="restaurant-empty">{t('restaurant.stock.changes_none')}</p>
          ) : (
            <DataTable
              headers={[
                t('restaurant.stock.when'),
                t('restaurant.stock.item'),
                t('restaurant.stock.cost_was'),
                t('restaurant.stock.cost_became'),
                t('restaurant.stock.reason'),
                t('restaurant.stock.by'),
              ]}
              rows={changes.state.value.map((c) => [
                <Cell key="w" label={t('restaurant.stock.when')}>
                  {formatDateTime(new Date(c.at), { locale, timeZone: me.time_zone })}
                </Cell>,
                <Cell key="i" label={t('restaurant.stock.item')}>
                  {name(c.product, locale)}
                  {c.scope === 'product' ? (
                    <small> · {t('restaurant.stock.scope_product')}</small>
                  ) : null}
                </Cell>,
                <Cell key="o" label={t('restaurant.stock.cost_was')}>
                  {money(c.old_cost, me, locale)}
                </Cell>,
                <Cell key="n" label={t('restaurant.stock.cost_became')}>
                  {money(c.new_cost, me, locale)}
                </Cell>,
                <Cell key="r" label={t('restaurant.stock.reason')}>
                  {c.reason}
                </Cell>,
                <Cell key="b" label={t('restaurant.stock.by')}>
                  {c.by}
                </Cell>,
              ])}
            />
          )
        ) : null}
      </section>
      {changing ? (
        <CostDialog
          t={t}
          locale={locale}
          me={me}
          branchId={branchId}
          product={changing.product}
          current={changing.cost}
          onClose={() => setChanging(null)}
          onDone={() => {
            setChanging(null);
            levels.reload();
            changes.reload();
          }}
        />
      ) : null}
    </>
  );
}

function CostDialog({
  t,
  locale,
  me,
  branchId,
  product,
  current,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string | null;
  readonly product: ProductRef;
  readonly current: string;
  readonly onClose: () => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [cost, setCost] = useState(current);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    if (!isCost(cost)) {
      setError(t('restaurant.stock.cost_invalid'));
      return;
    }
    if (!reason.trim()) {
      setError(t('restaurant.stock.reason_required'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await changeCost(locale, {
        branch_id: branchId,
        product_id: product.id,
        new_cost: cost,
        reason,
      });
      onDone();
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.fields.new_cost?.includes('unchanged')
          ? t('restaurant.stock.cost_unchanged')
          : t('restaurant.save_failed'),
      );
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('restaurant.stock.change_cost_of', { item: name(product, locale) })}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('action.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            {t('restaurant.stock.save_cost')}
          </Button>
        </>
      }
    >
      <div className="restaurant-form">
        <p className="medical-muted">
          {t('restaurant.stock.change_cost_help', {
            cost: money(current, me, locale),
            unit: product.unit,
          })}
        </p>
        <Field label={t('restaurant.stock.new_cost', { unit: product.unit })} required>
          <Input
            dir="ltr"
            inputMode="decimal"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
          />
        </Field>
        <Field label={t('restaurant.stock.reason')} required>
          <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error ? (
          <p className="pos__failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function Costs({
  t,
  locale,
  me,
  branchId,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly branchId: string | null;
}): React.JSX.Element {
  const [from, setFrom] = useState(today(me));
  const [to, setTo] = useState(today(me));
  const load = useCallback(
    (signal: AbortSignal) => loadCosts(locale, from, to, branchId, signal),
    [locale, from, to, branchId],
  );
  const report = useResource(load);
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.stock.costs_title')}</h2>
      <div className="cafe-form-row">
        <Field label={t('restaurant.stock.from')}>
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t('restaurant.stock.to')}>
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      {report.state.status === 'loading' ? <LoadingState t={t} rows={4} /> : null}
      {report.state.status === 'error' ? (
        <ErrorState t={t} error={report.state.error} onRetry={report.reload} />
      ) : null}
      {report.state.status === 'ready' ? (
        <>
          <dl className="cafe-totals">
            <div>
              <dt>{t('restaurant.stock.sales')}</dt>
              <dd>{money(report.state.value.totals.sales, me, locale)}</dd>
            </div>
            <div>
              <dt>{t('restaurant.stock.ingredients')}</dt>
              <dd>{money(report.state.value.totals.cost, me, locale)}</dd>
            </div>
            <div>
              <dt>{t('restaurant.stock.margin')}</dt>
              <dd>
                {report.state.value.totals.margin_percent
                  ? `${report.state.value.totals.margin_percent}%`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>{t('restaurant.stock.waste_total')}</dt>
              <dd>{money(report.state.value.totals.waste, me, locale)}</dd>
            </div>
            <div>
              <dt>{t('restaurant.stock.gap_total')}</dt>
              <dd>{money(report.state.value.totals.count_gap, me, locale)}</dd>
            </div>
          </dl>
          <p className="medical-muted">{t('restaurant.stock.costs_help')}</p>
          {report.state.value.items.length === 0 ? (
            <p className="restaurant-empty">{t('restaurant.stock.no_sales')}</p>
          ) : (
            <DataTable
              headers={[
                t('restaurant.stock.item'),
                t('restaurant.stock.units'),
                t('restaurant.stock.sales'),
                t('restaurant.stock.cost_each'),
                t('restaurant.stock.margin'),
              ]}
              rows={report.state.value.items.map((i) => [
                <Cell key="n" label={t('restaurant.stock.item')}>
                  {i.name}
                  {i.size_name ? <small> · {i.size_name}</small> : null}
                </Cell>,
                <Cell key="u" label={t('restaurant.stock.units')}>
                  {String(i.units)}
                </Cell>,
                <Cell key="s" label={t('restaurant.stock.sales')}>
                  {money(i.sales, me, locale)}
                </Cell>,
                <Cell key="c" label={t('restaurant.stock.cost_each')}>
                  {i.cost_per_unit ? money(i.cost_per_unit, me, locale) : '—'}
                  {i.unknown_units > 0 ? (
                    <small>
                      {' '}
                      · {t('restaurant.stock.no_recipe_units', { count: String(i.unknown_units) })}
                    </small>
                  ) : null}
                </Cell>,
                <Cell key="m" label={t('restaurant.stock.margin')}>
                  {i.margin_percent ? `${i.margin_percent}%` : '—'}
                </Cell>,
              ])}
            />
          )}
        </>
      ) : null}
    </section>
  );
}

function Recipes({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadPrepRecipes(locale, signal), [locale]);
  const list = useResource(load);
  const productsLoad = useCallback(
    (signal: AbortSignal) => loadStockProducts(locale, me.branches[0]?.id ?? null, signal),
    [locale, me.branches],
  );
  const products = useResource(productsLoad);
  const [editing, setEditing] = useState<PrepRecipe | 'new' | null>(null);
  return (
    <section className="restaurant-card">
      <div className="cafe-head">
        <div>
          <h2>{t('restaurant.stock.recipes_title')}</h2>
          <p className="medical-muted">{t('restaurant.stock.recipes_help')}</p>
        </div>
        <Button disabled={products.state.status !== 'ready'} onClick={() => setEditing('new')}>
          {t('restaurant.stock.add_recipe')}
        </Button>
      </div>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={2} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <p className="restaurant-empty">{t('restaurant.stock.no_recipes_owner')}</p>
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <ul className="cafe-list">
          {list.state.value.map((r) => (
            <li key={r.id}>
              <strong>{name(r.product, locale)}</strong>
              <span dir="ltr">
                {qty(r.yield)} {r.product.unit}
              </span>
              <small>
                {r.lines
                  .map((l) => `${qty(l.quantity)} ${l.product.unit} ${name(l.product, locale)}`)
                  .join(' · ')}
              </small>
              {r.batch_cost ? <small>{money(r.batch_cost, me, locale)}</small> : null}
              {r.archived ? <Badge tone="cancelled">{t('restaurant.cafe.archived')}</Badge> : null}
              <Button
                variant="secondary"
                size="sm"
                disabled={products.state.status !== 'ready'}
                onClick={() => setEditing(r)}
              >
                {t('restaurant.edit')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {editing && products.state.status === 'ready' ? (
        <RecipeDialog
          t={t}
          locale={locale}
          recipe={editing === 'new' ? null : editing}
          products={products.state.value}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            list.replace(next);
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

interface Line {
  readonly key: number;
  productId: string;
  quantity: string;
}
let lineKey = 0;

function RecipeDialog({
  t,
  locale,
  recipe,
  products,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly recipe: PrepRecipe | null;
  readonly products: readonly StockProduct[];
  readonly onClose: () => void;
  readonly onSaved: (list: PrepRecipe[]) => void;
}): React.JSX.Element {
  const [productId, setProductId] = useState(recipe?.product.id ?? '');
  const [made, setMade] = useState(recipe?.yield ? qty(recipe.yield) : '1');
  const [archived, setArchived] = useState(recipe?.archived ?? false);
  const [lines, setLines] = useState<Line[]>(
    recipe?.lines.map((l) => ({
      key: (lineKey += 1),
      productId: l.product.id,
      quantity: qty(l.quantity),
    })) ?? [{ key: (lineKey += 1), productId: '', quantity: '' }],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const filled = lines.filter((l) => l.productId !== '');
    if (
      !productId ||
      !isQuantity(made) ||
      filled.length === 0 ||
      filled.some((l) => !isQuantity(l.quantity))
    ) {
      setError(t('restaurant.stock.recipe_incomplete'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await savePrepRecipe(locale, recipe?.id ?? null, {
          product_id: productId,
          yield: made.trim(),
          ...(recipe ? { archived } : {}),
          lines: filled.map((l) => ({ product_id: l.productId, quantity: l.quantity.trim() })),
        }),
      );
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.fields.product_id?.includes('already_taken')
          ? t('restaurant.stock.recipe_exists')
          : t('restaurant.save_failed'),
      );
      setBusy(false);
    }
  };
  const update = (key: number, patch: Partial<Line>): void =>
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const option = (p: StockProduct): React.JSX.Element => (
    <option key={p.id} value={p.id}>
      {name(p, locale)} ({p.unit})
    </option>
  );
  return (
    <Modal
      open
      title={recipe ? t('restaurant.stock.edit_recipe') : t('restaurant.stock.add_recipe')}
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
        <div className="restaurant-form__row">
          <Field label={t('restaurant.stock.makes')}>
            <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">{t('restaurant.cafe.pick_product')}</option>
              {products.map(option)}
            </Select>
          </Field>
          <Field label={t('restaurant.stock.yield')} helper={t('restaurant.stock.yield_help')}>
            <Input
              value={made}
              inputMode="decimal"
              dir="ltr"
              onChange={(e) => setMade(e.target.value)}
            />
          </Field>
        </div>
        <fieldset className="cafe-rows">
          <legend>{t('restaurant.stock.from_products')}</legend>
          {lines.map((l) => (
            <div key={l.key} className="cafe-rows__row">
              <Select
                value={l.productId}
                aria-label={t('restaurant.cafe.product')}
                onChange={(e) => update(l.key, { productId: e.target.value })}
              >
                <option value="">{t('restaurant.cafe.pick_product')}</option>
                {products.filter((p) => p.id !== productId).map(option)}
              </Select>
              <Input
                value={l.quantity}
                inputMode="decimal"
                dir="ltr"
                aria-label={t('restaurant.cafe.quantity')}
                onChange={(e) => update(l.key, { quantity: e.target.value })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('restaurant.cafe.remove_choice')}
                onClick={() => setLines((current) => current.filter((x) => x.key !== l.key))}
              >
                ×
              </button>
            </div>
          ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setLines((current) => [
                ...current,
                { key: (lineKey += 1), productId: '', quantity: '' },
              ])
            }
          >
            {t('restaurant.cafe.add_product')}
          </Button>
        </fieldset>
        {recipe ? (
          <label className="restaurant-check">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
            />
            {t('restaurant.stock.archive_recipe')}
          </label>
        ) : null}
        {error ? <p className="pos__failure">{error}</p> : null}
      </div>
    </Modal>
  );
}
