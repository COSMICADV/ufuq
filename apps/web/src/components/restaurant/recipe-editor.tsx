'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, fetchMany } from '../../lib/api-client';
import type { Product } from '../../lib/inventory';
import { productName } from '../../lib/inventory';
import { isRecipeQuantity, loadRecipe, saveRecipe } from '../../lib/restaurant';
import type { MenuItem, Recipe, RestaurantMe } from '../../lib/restaurant';
import { Badge, Button, Field, Input, Modal } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { money } from './restaurant-parts';

/**
 * Phase R2 — a menu item's recipe: which inventory products one unit is made
 * of, and how much of each. Lines without a size are the item's recipe; a
 * size can have lines of its own, which then replace the item's for that
 * size. The server works out the cost (from each product's average cost)
 * and the margin over each price; this screen only shows them.
 */

interface Row {
  readonly key: string;
  readonly productId: string;
  readonly label: string;
  readonly unit: string;
  readonly sizeId: string | null;
  readonly quantity: string;
}

let nextKey = 0;
function rowKey(): string {
  nextKey += 1;
  return `r${String(nextKey)}`;
}

export function RecipeDialog({
  locale,
  t,
  me,
  item,
  onClose,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly item: MenuItem;
  readonly onClose: () => void;
}): React.JSX.Element {
  const load = useCallback(
    (signal: AbortSignal) => loadRecipe(locale, item.id, signal),
    [locale, item.id],
  );
  const recipe = useResource(load);

  return (
    <Modal
      open
      title={t('restaurant.recipe.title', { name: item.name })}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
    >
      {recipe.state.status === 'loading' ? (
        <LoadingState t={t} rows={4} />
      ) : recipe.state.status === 'error' ? (
        <ErrorState t={t} error={recipe.state.error} onRetry={recipe.reload} />
      ) : (
        <Editor
          locale={locale}
          t={t}
          me={me}
          item={item}
          initial={recipe.state.value}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function Editor({
  locale,
  t,
  me,
  item,
  initial,
  onClose,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly item: MenuItem;
  readonly initial: Recipe;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [current, setCurrent] = useState<Recipe>(initial);
  const [rows, setRows] = useState<Row[]>(() =>
    initial.lines.map((l) => ({
      key: rowKey(),
      productId: l.product.id,
      label: productName(l.product, locale),
      unit: l.product.unit,
      sizeId: l.size_id,
      quantity: l.quantity,
    })),
  );
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const change = (next: Row[]): void => {
    setRows(next);
    setDirty(true);
    setSaved(false);
  };
  const update = (key: string, patch: Partial<Row>): void =>
    change(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const add = (product: Product, sizeId: string | null): void => {
    if (rows.some((r) => r.productId === product.id && r.sizeId === sizeId)) return;
    change([
      ...rows,
      {
        key: rowKey(),
        productId: product.id,
        label: productName(product, locale),
        unit: product.unit,
        sizeId,
        quantity: '',
      },
    ]);
  };

  const save = async (): Promise<void> => {
    if (rows.some((r) => !isRecipeQuantity(r.quantity))) {
      setError(t('restaurant.recipe.quantity_invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await saveRecipe(
        locale,
        item.id,
        rows.map((r) => ({
          product_id: r.productId,
          size_id: r.sizeId,
          quantity: r.quantity.trim(),
        })),
      );
      setCurrent(next);
      setDirty(false);
      setSaved(true);
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 422
          ? t('restaurant.recipe.save_refused')
          : t('restaurant.save_failed'),
      );
    } finally {
      setBusy(false);
    }
  };

  // The groups shown: the item's own recipe, then one per size.
  const groups: { id: string | null; label: string }[] = [
    {
      id: null,
      label:
        item.sizes.length > 0 ? t('restaurant.recipe.all_sizes') : t('restaurant.recipe.recipe'),
    },
    ...item.sizes.map((s) => ({ id: s.id, label: s.name })),
  ];
  const lineCost = (row: Row): string | null =>
    current.lines.find((l) => l.product.id === row.productId && l.size_id === row.sizeId)?.cost ??
    null;

  return (
    <div className="recipe-editor">
      <p className="medical-muted">
        {item.sizes.length > 0 ? t('restaurant.recipe.help_sizes') : t('restaurant.recipe.help')}
      </p>

      <table className="recipe-costs">
        <caption>{t('restaurant.recipe.costs_title')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('restaurant.recipe.size')}</th>
            <th scope="col">{t('restaurant.recipe.price')}</th>
            <th scope="col">{t('restaurant.recipe.cost')}</th>
            <th scope="col">{t('restaurant.recipe.margin')}</th>
          </tr>
        </thead>
        <tbody>
          {current.costs.map((c) => (
            <tr key={c.size_id ?? 'item'}>
              <th scope="row">{c.size_name ?? item.name}</th>
              <td>{money(c.price, me, locale)}</td>
              <td>{c.cost === null ? '—' : money(c.cost, me, locale)}</td>
              <td>
                {c.margin_percent === null ? (
                  '—'
                ) : (
                  <Badge tone={Number(c.margin_percent) >= 60 ? 'success' : 'warning'}>
                    {`${c.margin_percent}%`}
                  </Badge>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {dirty ? <p className="recipe-editor__note">{t('restaurant.recipe.unsaved')}</p> : null}

      {groups.map((group) => {
        const own = rows.filter((r) => r.sizeId === group.id);
        if (group.id !== null && own.length === 0) {
          return (
            <section key={group.id} className="recipe-group recipe-group--empty">
              <h3>{group.label}</h3>
              <p className="medical-muted">{t('restaurant.recipe.uses_item_recipe')}</p>
              <ProductPicker
                locale={locale}
                t={t}
                label={t('restaurant.recipe.own_recipe_for', { size: group.label })}
                onPick={(p) => add(p, group.id)}
              />
            </section>
          );
        }
        return (
          <section key={group.id ?? 'item'} className="recipe-group">
            <h3>{group.label}</h3>
            {own.length === 0 ? (
              <p className="medical-muted">{t('restaurant.recipe.empty')}</p>
            ) : (
              <ul className="recipe-lines">
                {own.map((row) => {
                  const cost = dirty ? null : lineCost(row);
                  return (
                    <li key={row.key}>
                      <span className="recipe-lines__name">{row.label}</span>
                      <Input
                        aria-label={t('restaurant.recipe.quantity_for', { name: row.label })}
                        value={row.quantity}
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="0.000"
                        onChange={(e) => update(row.key, { quantity: e.target.value })}
                      />
                      <span className="recipe-lines__unit">{row.unit}</span>
                      <span className="recipe-lines__cost">
                        {cost === null ? '' : money(cost, me, locale)}
                      </span>
                      <button
                        type="button"
                        className="recipe-lines__remove"
                        aria-label={t('restaurant.recipe.remove_named', { name: row.label })}
                        title={t('restaurant.recipe.remove')}
                        onClick={() => change(rows.filter((r) => r.key !== row.key))}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <ProductPicker
              locale={locale}
              t={t}
              label={t('restaurant.recipe.add_ingredient')}
              onPick={(p) => add(p, group.id)}
            />
          </section>
        );
      })}

      {error ? (
        <p className="pos__failure" role="alert">
          {error}
        </p>
      ) : null}
      {saved ? <p className="medical-notice">{t('restaurant.recipe.saved')}</p> : null}
      <div className="medical-actions recipe-editor__actions">
        <Button variant="ghost" onClick={onClose}>
          {t('restaurant.close')}
        </Button>
        <Button loading={busy} disabled={!dirty} onClick={() => void save()}>
          {t('restaurant.recipe.save')}
        </Button>
      </div>
    </div>
  );
}

/** Search the inventory's active products by name or SKU and pick one. */
function ProductPicker({
  locale,
  t,
  label,
  onPick,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly label: string;
  readonly onPick: (product: Product) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<readonly Product[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const query: Record<string, string> = { per_page: '20', status: 'active' };
      if (search.trim() !== '') query.search = search.trim();
      fetchMany<Product>('/products', { locale, signal: controller.signal, query }).then(
        (result) => {
          setFound(result.items);
          setFailed(false);
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setFailed(true);
            if (!(error instanceof ApiError)) setFound([]);
          }
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, search, locale]);

  if (!open) {
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        + {label}
      </Button>
    );
  }
  return (
    <div className="recipe-picker">
      <Field label={t('restaurant.recipe.search_products')}>
        <Input
          autoFocus
          value={search}
          placeholder={t('restaurant.recipe.search_hint')}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>
      {failed ? <p className="pos__failure">{t('restaurant.recipe.products_failed')}</p> : null}
      {found !== null && found.length === 0 && !failed ? (
        <p className="medical-muted">{t('restaurant.recipe.no_products')}</p>
      ) : null}
      <ul className="recipe-picker__list">
        {(found ?? []).map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => {
                onPick(p);
                setOpen(false);
                setSearch('');
              }}
            >
              <strong>{productName(p, locale)}</strong>
              <span>
                {p.sku} · {p.unit}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
        {t('restaurant.cancel')}
      </Button>
    </div>
  );
}
