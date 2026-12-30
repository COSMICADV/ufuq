'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, fetchMany, issueKeys } from '../../lib/api-client';
import {
  isQuantity,
  loadCafeSettings,
  loadChoiceGroups,
  loadChoiceRecipe,
  loadStations,
  saveCafeSettings,
  saveChoiceGroup,
  saveChoiceRecipe,
  saveStation,
} from '../../lib/cafe';
import type { ChoiceGroup, ProductRef, Station } from '../../lib/cafe';
import { isMoney, loadMenu } from '../../lib/restaurant';
import type { CafeSettings, MenuItem, RestaurantMe } from '../../lib/restaurant';
import { Badge, Button, EmptyState, Field, Input, Modal, Select, Toggle } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { money, RestaurantGate, restaurantBase } from './restaurant-parts';
import { StampCardSettings } from './regulars';
import type { Surface } from './restaurant-parts';

/** `/admin/restaurant/cafe` — the cafe setting, stations and choice groups (owner). */
export function RestaurantCafe({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const base = restaurantBase(locale, surface);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.cafe.title')}
      description={t('restaurant.cafe.help')}
      crumbs={[
        { label: t('restaurant.nav.home'), href: base },
        { label: t('restaurant.cafe.title') },
      ]}
      need="owner"
    >
      {(me) => (
        <div className="cafe-setup">
          <Settings t={t} locale={locale} />
          <Stations t={t} locale={locale} />
          <Groups t={t} locale={locale} me={me} />
          <StampCardSettings t={t} locale={locale} />
        </div>
      )}
    </RestaurantGate>
  );
}

function Settings({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadCafeSettings(locale, signal), [locale]);
  const settings = useResource(load);
  const [busy, setBusy] = useState<keyof CafeSettings | null>(null);
  const [failure, setFailure] = useState(false);
  if (settings.state.status === 'loading') return <LoadingState t={t} rows={3} />;
  if (settings.state.status === 'error')
    return <ErrorState t={t} error={settings.state.error} onRetry={settings.reload} />;
  const value = settings.state.value;
  const change = async (key: keyof CafeSettings, next: boolean): Promise<void> => {
    setBusy(key);
    setFailure(false);
    try {
      settings.replace(await saveCafeSettings(locale, { [key]: next }));
    } catch {
      setFailure(true);
    }
    setBusy(null);
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.cafe.how')}</h2>
      {(['counter_first', 'prices_include_tax', 'tips'] as const).map((key) => (
        <div key={key} className="cafe-setting">
          <Toggle
            label={t(`restaurant.cafe.${key}`)}
            checked={value[key]}
            disabled={busy !== null}
            onChange={(e) => void change(key, e.target.checked)}
          />
          <p className="medical-muted">{t(`restaurant.cafe.${key}_help`)}</p>
        </div>
      ))}
      {failure ? (
        <p className="pos__failure" role="alert">
          {t('restaurant.save_failed')}
        </p>
      ) : null}
    </section>
  );
}

function Stations({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadStations(locale, signal), [locale]);
  const list = useResource(load);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async (): Promise<void> => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      list.replace(await saveStation(locale, null, { name: name.trim() }));
      setName('');
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.fields.name
          ? t('validation.already_taken')
          : t('restaurant.save_failed'),
      );
    }
    setBusy(false);
  };
  const archive = async (station: Station): Promise<void> => {
    try {
      list.replace(await saveStation(locale, station.id, { archived: !station.archived }));
    } catch {
      setError(t('restaurant.save_failed'));
    }
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.cafe.stations')}</h2>
      <p className="medical-muted">{t('restaurant.cafe.stations_help')}</p>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={2} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' ? (
        list.state.value.length === 0 ? (
          <p className="restaurant-empty">{t('restaurant.cafe.no_stations')}</p>
        ) : (
          <ul className="cafe-list">
            {list.state.value.map((s) => (
              <li key={s.id}>
                <strong>{s.name}</strong>
                <small>
                  {t('restaurant.cafe.categories_count', { count: String(s.category_count) })}
                </small>
                {s.archived ? (
                  <Badge tone="cancelled">{t('restaurant.cafe.archived')}</Badge>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => void archive(s)}>
                  {s.archived ? t('restaurant.cafe.restore') : t('restaurant.cafe.archive')}
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      <form
        className="cafe-inline"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Field label={t('restaurant.cafe.station_name')} {...(error ? { error } : {})}>
          <Input
            value={name}
            maxLength={60}
            placeholder={t('restaurant.cafe.station_hint')}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Button type="submit" loading={busy} disabled={!name.trim()}>
          {t('restaurant.cafe.add_station')}
        </Button>
      </form>
    </section>
  );
}

function Groups({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadChoiceGroups(locale, true, signal),
    [locale],
  );
  const list = useResource(load);
  const [editing, setEditing] = useState<ChoiceGroup | 'new' | null>(null);
  const [recipeOf, setRecipeOf] = useState<{ id: string; name: string } | null>(null);
  return (
    <section className="restaurant-card">
      <div className="cafe-head">
        <div>
          <h2>{t('restaurant.cafe.groups')}</h2>
          <p className="medical-muted">{t('restaurant.cafe.groups_help')}</p>
        </div>
        <Button onClick={() => setEditing('new')}>{t('restaurant.cafe.add_group')}</Button>
      </div>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={3} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <EmptyState
          title={t('restaurant.cafe.no_groups')}
          description={t('restaurant.cafe.no_groups_help')}
          action={null}
        />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <ul className="cafe-groups">
          {list.state.value.map((g) => (
            <li key={g.id} className={g.archived ? 'cafe-groups__archived' : undefined}>
              <div className="cafe-groups__head">
                <strong>{g.name}</strong>
                <small>{ruleText(t, g.min_choices, g.max_choices)}</small>
                <small>{t('restaurant.cafe.items_count', { count: String(g.item_count) })}</small>
                {g.archived ? (
                  <Badge tone="cancelled">{t('restaurant.cafe.archived')}</Badge>
                ) : null}
                <Button variant="secondary" size="sm" onClick={() => setEditing(g)}>
                  {t('restaurant.edit')}
                </Button>
              </div>
              <ul className="cafe-choices">
                {g.choices.map((c) => (
                  <li key={c.id}>
                    <span>
                      {c.name}
                      {!c.available ? <small> · {t('restaurant.menu.unavailable')}</small> : null}
                    </span>
                    <small>{c.price === '0.00' ? '' : `+ ${money(c.price, me, locale)}`}</small>
                    <button
                      type="button"
                      className="restaurant-link"
                      onClick={() => setRecipeOf({ id: c.id, name: `${g.name}: ${c.name}` })}
                    >
                      {(c.recipe_lines ?? 0) > 0
                        ? t('restaurant.cafe.uses_stock', { count: String(c.recipe_lines ?? 0) })
                        : t('restaurant.cafe.set_stock')}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <GroupDialog
          t={t}
          locale={locale}
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {recipeOf ? (
        <ChoiceStockDialog
          t={t}
          locale={locale}
          choice={recipeOf}
          onClose={() => {
            setRecipeOf(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function ruleText(t: Translator, min: number, max: number): string {
  if (min === 1 && max === 1) return t('restaurant.cafe.rule_one');
  if (min === 0 && max === 1) return t('restaurant.cafe.rule_optional_one');
  if (min === 0) return t('restaurant.cafe.rule_up_to', { max: String(max) });
  return t('restaurant.cafe.rule_between', { min: String(min), max: String(max) });
}

interface ChoiceRow {
  readonly key: number;
  readonly id?: string;
  name: string;
  price: string;
  available: boolean;
  /** "dish" or "dish|size" for a combo's part; empty for an ordinary choice. */
  dish: string;
}

let rowKey = 0;

function GroupDialog({
  t,
  locale,
  group,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly group: ChoiceGroup | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(group?.name ?? '');
  const [min, setMin] = useState(String(group?.min_choices ?? 1));
  const [max, setMax] = useState(String(group?.max_choices ?? 1));
  const [archived, setArchived] = useState(group?.archived ?? false);
  const [rows, setRows] = useState<ChoiceRow[]>(
    group?.choices.map((c) => ({
      key: (rowKey += 1),
      id: c.id,
      name: c.name,
      price: c.price,
      available: c.available,
      dish: [c.menu_item_id, c.size_id].filter(Boolean).join('|'),
    })) ?? [
      { key: (rowKey += 1), name: '', price: '0.00', available: true, dish: '' },
      { key: (rowKey += 1), name: '', price: '0.00', available: true, dish: '' },
    ],
  );
  // The dishes a combo is made of; the list is only a help, so a failure hides it.
  const [menu, setMenu] = useState<readonly MenuItem[]>([]);
  useEffect(() => {
    loadMenu(locale).then(
      (value) => setMenu(value.items),
      () => undefined,
    );
  }, [locale]);
  const dishes = menu.flatMap((item) =>
    item.sizes.length === 0
      ? [{ value: item.id, label: item.name }]
      : item.sizes.map((s) => ({
          value: `${item.id}|${s.id}`,
          label: `${item.name} · ${s.name}`,
        })),
  );
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const minN = Number.parseInt(min, 10);
  const maxN = Number.parseInt(max, 10);
  const save = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (!name.trim()) problems.name = t('validation.required');
    if (!Number.isInteger(minN) || minN < 0 || minN > 20)
      problems.min_choices = t('validation.invalid');
    if (!Number.isInteger(maxN) || maxN < 1 || maxN > 20)
      problems.max_choices = t('validation.invalid');
    else if (Number.isInteger(minN) && minN > maxN)
      problems.max_choices = t('restaurant.cafe.min_above_max');
    const filled = rows.filter((r) => r.name.trim() !== '');
    if (filled.length === 0) problems.choices = t('restaurant.cafe.need_choice');
    if (filled.some((r) => !isMoney(r.price || '0')))
      problems.choices = t('restaurant.menu.rows_invalid');
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    try {
      await saveChoiceGroup(locale, group?.id ?? null, {
        name: name.trim(),
        min_choices: minN,
        max_choices: maxN,
        ...(group ? { archived } : {}),
        choices: filled.map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          name: r.name.trim(),
          price: (r.price || '0').trim(),
          available: r.available,
          menu_item_id: r.dish.split('|')[0] || null,
          size_id: r.dish.split('|')[1] ?? null,
        })),
      });
      onSaved();
    } catch (failure) {
      const mapped =
        failure instanceof ApiError
          ? Object.fromEntries(Object.entries(issueKeys(failure)).map(([k, v]) => [k, t(v)]))
          : {};
      setErrors(Object.keys(mapped).length > 0 ? mapped : { form: t('restaurant.save_failed') });
      setBusy(false);
    }
  };
  const update = (key: number, patch: Partial<ChoiceRow>): void =>
    setRows((current) => current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <Modal
      open
      title={group ? t('restaurant.cafe.edit_group') : t('restaurant.cafe.add_group')}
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
          label={t('restaurant.cafe.group_name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input
            value={name}
            maxLength={80}
            placeholder={t('restaurant.cafe.group_hint')}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.cafe.min_choices')}
            helper={t('restaurant.cafe.min_help')}
            {...(errors.min_choices ? { error: errors.min_choices } : {})}
          >
            <Input
              value={min}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setMin(e.target.value)}
            />
          </Field>
          <Field
            label={t('restaurant.cafe.max_choices')}
            {...(errors.max_choices ? { error: errors.max_choices } : {})}
          >
            <Input
              value={max}
              inputMode="numeric"
              dir="ltr"
              onChange={(e) => setMax(e.target.value)}
            />
          </Field>
        </div>
        <fieldset className="cafe-rows">
          <legend>{t('restaurant.cafe.choices')}</legend>
          <p className="medical-muted">{t('restaurant.growth.combo_help')}</p>
          {rows.map((r) => (
            <div key={r.key} className="cafe-rows__row">
              <Input
                value={r.name}
                maxLength={80}
                aria-label={t('restaurant.cafe.choice_name')}
                placeholder={t('restaurant.cafe.choice_hint')}
                onChange={(e) => update(r.key, { name: e.target.value })}
              />
              <Input
                value={r.price}
                inputMode="decimal"
                dir="ltr"
                aria-label={t('restaurant.cafe.choice_price')}
                onChange={(e) => update(r.key, { price: e.target.value })}
              />
              <Select
                value={r.dish}
                aria-label={t('restaurant.growth.combo_dish')}
                onChange={(e) => {
                  const dish = dishes.find((d) => d.value === e.target.value);
                  update(r.key, {
                    dish: e.target.value,
                    ...(dish && !r.name.trim() ? { name: dish.label.slice(0, 80) } : {}),
                  });
                }}
              >
                <option value="">{t('restaurant.growth.combo_none')}</option>
                {r.dish && !dishes.some((d) => d.value === r.dish) ? (
                  <option value={r.dish}>{r.name}</option>
                ) : null}
                {dishes.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </Select>
              <Toggle
                label={t('restaurant.menu.available')}
                checked={r.available}
                onChange={(e) => update(r.key, { available: e.target.checked })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('restaurant.cafe.remove_choice')}
                onClick={() => setRows((current) => current.filter((x) => x.key !== r.key))}
              >
                ×
              </button>
            </div>
          ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setRows((current) => [
                ...current,
                { key: (rowKey += 1), name: '', price: '0.00', available: true, dish: '' },
              ])
            }
          >
            {t('restaurant.cafe.add_choice')}
          </Button>
          {errors.choices ? <p className="pos__failure">{errors.choices}</p> : null}
        </fieldset>
        {group ? (
          <Toggle
            label={t('restaurant.cafe.archive_group')}
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
          />
        ) : null}
        {errors.form ? <p className="pos__failure">{errors.form}</p> : null}
      </div>
    </Modal>
  );
}

interface StockRow {
  readonly key: number;
  productId: string;
  quantity: string;
  replaces: string;
}

/** What one choice does to stock: adds a product, or puts it in place of one of the recipe's. */
function ChoiceStockDialog({
  t,
  locale,
  choice,
  onClose,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly choice: { readonly id: string; readonly name: string };
  readonly onClose: () => void;
}): React.JSX.Element {
  const [products, setProducts] = useState<readonly ProductRef[] | null>(null);
  const [rows, setRows] = useState<StockRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    Promise.all([
      loadChoiceRecipe(locale, choice.id),
      fetchMany<ProductRef & { status: string }>('/products', {
        locale,
        query: { per_page: '100', status: 'active' },
      }),
    ]).then(
      ([recipe, list]) => {
        setProducts(list.items);
        setRows(
          recipe.lines.map((l) => ({
            key: (rowKey += 1),
            productId: l.product.id,
            quantity: l.quantity,
            replaces: l.replaces?.id ?? '',
          })),
        );
      },
      () => setLoadFailed(true),
    );
  }, [locale, choice.id]);
  const label = (p: ProductRef): string => `${locale === 'ar' ? p.name_ar : p.name_en} (${p.unit})`;
  const save = async (): Promise<void> => {
    if (!rows) return;
    const filled = rows.filter((r) => r.productId !== '');
    if (filled.some((r) => !isQuantity(r.quantity))) {
      setError(t('restaurant.cafe.quantity_invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveChoiceRecipe(
        locale,
        choice.id,
        filled.map((r) => ({
          product_id: r.productId,
          quantity: r.quantity.trim(),
          replaces_product_id: r.replaces || null,
        })),
      );
      onClose();
    } catch {
      setError(t('restaurant.save_failed'));
      setBusy(false);
    }
  };
  const update = (key: number, patch: Partial<StockRow>): void =>
    setRows((current) => (current ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <Modal
      open
      title={choice.name}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button loading={busy} disabled={rows === null} onClick={() => void save()}>
            {t('restaurant.save')}
          </Button>
        </>
      }
    >
      {loadFailed ? (
        <p className="pos__failure">{t('restaurant.load_failed')}</p>
      ) : rows === null || products === null ? (
        <LoadingState t={t} rows={2} />
      ) : (
        <div className="restaurant-form">
          <p className="medical-muted">{t('restaurant.cafe.choice_stock_help')}</p>
          {rows.map((r) => (
            <div key={r.key} className="cafe-rows__row cafe-rows__row--stock">
              <Select
                value={r.productId}
                aria-label={t('restaurant.cafe.product')}
                onChange={(e) => update(r.key, { productId: e.target.value })}
              >
                <option value="">{t('restaurant.cafe.pick_product')}</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {label(p)}
                  </option>
                ))}
              </Select>
              <Input
                value={r.quantity}
                inputMode="decimal"
                dir="ltr"
                aria-label={t('restaurant.cafe.quantity')}
                onChange={(e) => update(r.key, { quantity: e.target.value })}
              />
              <Select
                value={r.replaces}
                aria-label={t('restaurant.cafe.in_place_of')}
                onChange={(e) => update(r.key, { replaces: e.target.value })}
              >
                <option value="">{t('restaurant.cafe.adds_to_recipe')}</option>
                {products
                  .filter((p) => p.id !== r.productId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {t('restaurant.cafe.instead_of', { name: label(p) })}
                    </option>
                  ))}
              </Select>
              <button
                type="button"
                className="icon-button"
                aria-label={t('restaurant.cafe.remove_choice')}
                onClick={() => setRows((current) => (current ?? []).filter((x) => x.key !== r.key))}
              >
                ×
              </button>
            </div>
          ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setRows((current) => [
                ...(current ?? []),
                { key: (rowKey += 1), productId: '', quantity: '', replaces: '' },
              ])
            }
          >
            {t('restaurant.cafe.add_product')}
          </Button>
          {error ? <p className="pos__failure">{error}</p> : null}
        </div>
      )}
    </Modal>
  );
}
