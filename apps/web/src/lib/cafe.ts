/**
 * 1to1OS Business — the cafe: the calls for its settings, stations, choice
 * groups, the bar's "made", and the stock work behind the bar, plus the
 * till's own check of a drink's choices (the server checks them again).
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import type { BranchRef, CafeSettings, MenuGroup, Order } from './restaurant';
import { toMinor } from './restaurant';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

function branchQuery(branchId: string | null | undefined): Record<string, string> {
  return branchId ? { branch_id: branchId } : {};
}

// --- Settings and stations ----------------------------------------------------

export function loadCafeSettings(locale: Locale, signal?: AbortSignal): Promise<CafeSettings> {
  return fetchOne<CafeSettings>('/restaurant/cafe/settings', opts(locale, signal));
}

export function saveCafeSettings(
  locale: Locale,
  body: Partial<CafeSettings>,
): Promise<CafeSettings> {
  return fetchOne<CafeSettings>('/restaurant/cafe/settings', { locale, method: 'PUT', body });
}

export interface Station extends BranchRef {
  readonly sort_order: number;
  readonly archived: boolean;
  readonly category_count: number;
}

export function loadStations(locale: Locale, signal?: AbortSignal): Promise<Station[]> {
  return fetchOne<Station[]>('/restaurant/stations', opts(locale, signal));
}

export function saveStation(
  locale: Locale,
  id: string | null,
  body: { readonly name?: string; readonly sort_order?: number; readonly archived?: boolean },
): Promise<Station[]> {
  return fetchOne<Station[]>(id ? `/restaurant/stations/${id}` : '/restaurant/stations', {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

// --- Choice groups --------------------------------------------------------------

export interface ChoiceGroup {
  readonly id: string;
  readonly name: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly sort_order: number;
  readonly archived: boolean;
  readonly item_count: number;
  readonly choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly available: boolean;
    /** A combo's part: the dish (and size) of the menu it stands for. */
    readonly menu_item_id?: string | null;
    readonly size_id?: string | null;
    readonly recipe_lines?: number;
  }[];
}

export interface ChoiceGroupInput {
  readonly name: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly sort_order?: number;
  readonly archived?: boolean;
  readonly choices: readonly {
    readonly id?: string;
    readonly name: string;
    readonly price: string;
    readonly available?: boolean;
    readonly menu_item_id?: string | null;
    readonly size_id?: string | null;
  }[];
}

export function loadChoiceGroups(
  locale: Locale,
  archived = false,
  signal?: AbortSignal,
): Promise<ChoiceGroup[]> {
  return fetchOne<ChoiceGroup[]>('/restaurant/menu/groups', {
    ...opts(locale, signal),
    query: archived ? { archived: 'true' } : {},
  });
}

export function saveChoiceGroup(
  locale: Locale,
  id: string | null,
  body: ChoiceGroupInput,
): Promise<ChoiceGroup> {
  return fetchOne<ChoiceGroup>(id ? `/restaurant/menu/groups/${id}` : '/restaurant/menu/groups', {
    locale,
    method: id ? 'PUT' : 'POST',
    body,
  });
}

export function saveItemGroups(
  locale: Locale,
  itemId: string,
  groupIds: readonly string[],
): Promise<{ group_ids: string[] }> {
  return fetchOne<{ group_ids: string[] }>(`/restaurant/menu/items/${itemId}/groups`, {
    locale,
    method: 'PUT',
    body: { group_ids: groupIds },
  });
}

export interface ProductRef {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
}

export interface ChoiceRecipe {
  readonly choice_id: string;
  readonly lines: readonly {
    readonly id: string;
    readonly product: ProductRef;
    readonly quantity: string;
    readonly replaces: ProductRef | null;
    readonly unit_cost: string;
    readonly cost: string;
  }[];
}

export function loadChoiceRecipe(
  locale: Locale,
  choiceId: string,
  signal?: AbortSignal,
): Promise<ChoiceRecipe> {
  return fetchOne<ChoiceRecipe>(
    `/restaurant/menu/choices/${choiceId}/recipe`,
    opts(locale, signal),
  );
}

export function saveChoiceRecipe(
  locale: Locale,
  choiceId: string,
  lines: readonly {
    readonly product_id: string;
    readonly quantity: string;
    readonly replaces_product_id: string | null;
  }[],
): Promise<ChoiceRecipe> {
  return fetchOne<ChoiceRecipe>(`/restaurant/menu/choices/${choiceId}/recipe`, {
    locale,
    method: 'PUT',
    body: { lines },
  });
}

// --- The bar ------------------------------------------------------------------------

export function markMade(
  locale: Locale,
  orderId: string,
  lineId: string,
  made: boolean,
): Promise<Order> {
  return fetchOne<Order>(`/restaurant/orders/${orderId}/items/${lineId}/made`, {
    locale,
    method: 'POST',
    body: { made },
  });
}

// --- Stock behind the bar -----------------------------------------------------------

export const WASTE_REASONS = ['spilled', 'remade', 'expired', 'tasting', 'other'] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

export interface StockProduct extends ProductRef {
  readonly quantity: string;
  readonly unit_cost?: string;
}

export function loadStockProducts(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<StockProduct[]> {
  return fetchOne<StockProduct[]>('/restaurant/stock/products', {
    ...opts(locale, signal),
    query: branchQuery(branchId),
  });
}

export interface Waste {
  readonly id: string;
  readonly product: ProductRef;
  readonly quantity: string;
  readonly reason: WasteReason;
  readonly note: string | null;
  readonly cost?: string;
  readonly by: string;
  readonly at: string;
}

export function loadWaste(
  locale: Locale,
  branchId: string | null,
  date: string | null,
  signal?: AbortSignal,
): Promise<Waste[]> {
  return fetchOne<Waste[]>('/restaurant/stock/waste', {
    ...opts(locale, signal),
    query: { ...branchQuery(branchId), ...(date ? { date } : {}) },
  });
}

export function logWaste(
  locale: Locale,
  body: {
    readonly client_key: string;
    readonly branch_id?: string;
    readonly product_id: string;
    readonly quantity: string;
    readonly reason: WasteReason;
    readonly note?: string | null;
  },
): Promise<Waste> {
  return fetchOne<Waste>('/restaurant/stock/waste', { locale, method: 'POST', body });
}

export interface PrepRecipe {
  readonly id: string;
  readonly product: ProductRef;
  readonly yield: string;
  readonly note: string | null;
  readonly archived: boolean;
  readonly lines: readonly { readonly product: ProductRef; readonly quantity: string }[];
  readonly batch_cost?: string;
}

export interface PrepRecipeInput {
  readonly product_id: string;
  readonly yield: string;
  readonly note?: string | null;
  readonly archived?: boolean;
  readonly lines: readonly { readonly product_id: string; readonly quantity: string }[];
}

export function loadPrepRecipes(locale: Locale, signal?: AbortSignal): Promise<PrepRecipe[]> {
  return fetchOne<PrepRecipe[]>('/restaurant/prep-recipes', opts(locale, signal));
}

export function savePrepRecipe(
  locale: Locale,
  id: string | null,
  body: PrepRecipeInput,
): Promise<PrepRecipe[]> {
  return fetchOne<PrepRecipe[]>(
    id ? `/restaurant/prep-recipes/${id}` : '/restaurant/prep-recipes',
    {
      locale,
      method: id ? 'PUT' : 'POST',
      body,
    },
  );
}

export interface Batch {
  readonly id: string;
  readonly recipe_id: string;
  readonly product: ProductRef;
  readonly batches: string;
  readonly made: string;
  readonly cost?: string;
  readonly by: string;
  readonly at: string;
}

export function loadBatches(
  locale: Locale,
  branchId: string | null,
  date: string | null,
  signal?: AbortSignal,
): Promise<Batch[]> {
  return fetchOne<Batch[]>('/restaurant/stock/batches', {
    ...opts(locale, signal),
    query: { ...branchQuery(branchId), ...(date ? { date } : {}) },
  });
}

export function makeBatch(
  locale: Locale,
  body: {
    readonly client_key: string;
    readonly branch_id?: string;
    readonly recipe_id: string;
    readonly batches: string;
  },
): Promise<Batch> {
  return fetchOne<Batch>('/restaurant/stock/batches', { locale, method: 'POST', body });
}

export interface StockCount {
  readonly id: string;
  readonly branch: BranchRef;
  readonly note: string | null;
  readonly by: string;
  readonly at: string;
  readonly lines: readonly {
    readonly product: ProductRef;
    readonly expected: string;
    readonly counted: string;
    readonly gap: string;
    readonly value: string;
  }[];
  readonly gap_value: string;
}

export function loadCounts(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<StockCount[]> {
  return fetchOne<StockCount[]>('/restaurant/stock/counts', {
    ...opts(locale, signal),
    query: branchQuery(branchId),
  });
}

export function saveCount(
  locale: Locale,
  body: {
    readonly client_key: string;
    readonly branch_id?: string;
    readonly note?: string | null;
    readonly lines: readonly { readonly product_id: string; readonly counted: string }[];
  },
): Promise<StockCount> {
  return fetchOne<StockCount>('/restaurant/stock/counts', { locale, method: 'POST', body });
}

export interface CostReport {
  readonly from: string;
  readonly to: string;
  readonly items: readonly {
    readonly name: string;
    readonly size_name: string | null;
    readonly units: number;
    readonly sales: string;
    readonly cost: string;
    readonly cost_per_unit: string | null;
    readonly margin_percent: string | null;
    readonly unknown_units: number;
  }[];
  readonly totals: {
    readonly sales: string;
    readonly cost: string;
    readonly margin_percent: string | null;
    readonly waste: string;
    readonly count_gap: string;
  };
}

export function loadCosts(
  locale: Locale,
  from: string,
  to: string,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<CostReport> {
  return fetchOne<CostReport>('/restaurant/cafe/costs', {
    ...opts(locale, signal),
    query: { from, to, ...branchQuery(branchId) },
  });
}

// --- The till's check of a drink's choices (as the server does) ---------------------

export type ChoiceProblem = { readonly groupId: string; readonly problem: 'too_few' | 'too_many' };

/** The first group whose rule the chosen ids break, or null when they are fine. */
export function choiceProblem(
  groups: readonly MenuGroup[],
  chosen: readonly string[],
): ChoiceProblem | null {
  for (const group of groups) {
    const count = group.choices.filter((c) => chosen.includes(c.id)).length;
    if (count < group.min_choices) return { groupId: group.id, problem: 'too_few' };
    if (count > group.max_choices) return { groupId: group.id, problem: 'too_many' };
  }
  return null;
}

/**
 * Tap a choice: in a pick-one group it replaces the one chosen before; in a
 * pick-several group it toggles, and is ignored once the group is full.
 */
export function toggleChoice(
  group: MenuGroup,
  chosen: readonly string[],
  choiceId: string,
): string[] {
  const mine = new Set(group.choices.map((c) => c.id));
  if (chosen.includes(choiceId)) return chosen.filter((id) => id !== choiceId);
  if (group.max_choices === 1) return [...chosen.filter((id) => !mine.has(id)), choiceId];
  const count = chosen.filter((id) => mine.has(id)).length;
  return count >= group.max_choices ? [...chosen] : [...chosen, choiceId];
}

/** The price of the chosen choices, in minor units. */
export function choicesMinor(groups: readonly MenuGroup[], chosen: readonly string[]): bigint {
  let sum = 0n;
  for (const group of groups)
    for (const c of group.choices) if (chosen.includes(c.id)) sum += toMinor(c.price);
  return sum;
}

/** A group's first choice is chosen for a required pick-one group, so most drinks take one tap. */
export function defaultChoices(groups: readonly MenuGroup[]): string[] {
  return groups
    .filter((g) => g.min_choices === 1 && g.max_choices === 1)
    .flatMap((g) => {
      const first = g.choices.find((c) => c.available);
      return first ? [first.id] : [];
    });
}

/** A stock quantity: up to twelve digits and three decimals. */
export function isQuantity(value: string, allowZero = false): boolean {
  const v = value.trim();
  return /^\d{1,12}(\.\d{1,3})?$/.test(v) && (allowZero || /[1-9]/.test(v));
}

// --- Stock on a past day, and cost changes --------------------------------------

export interface StockOnDay {
  readonly date: string;
  readonly today: string;
  readonly items: readonly {
    readonly product: ProductRef;
    readonly quantity: string;
    readonly quantity_now: string;
    readonly unit_cost: string;
  }[];
}

export interface CostChange {
  readonly id: string;
  readonly product: ProductRef;
  /** 'stock': the branch's average cost moved; 'product': the product's own cost price. */
  readonly scope: 'stock' | 'product';
  readonly old_cost: string;
  readonly new_cost: string;
  readonly quantity: string;
  readonly reason: string;
  readonly by: string;
  readonly at: string;
}

export function loadStockOnDay(
  locale: Locale,
  branchId: string | null,
  date: string,
  signal?: AbortSignal,
): Promise<StockOnDay> {
  return fetchOne<StockOnDay>('/restaurant/stock/on-day', {
    ...opts(locale, signal),
    query: { ...branchQuery(branchId), date },
  });
}

export function loadCostChanges(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<CostChange[]> {
  return fetchOne<CostChange[]>('/restaurant/stock/cost-changes', {
    ...opts(locale, signal),
    query: branchQuery(branchId),
  });
}

/** A cost as the owner types it: up to two decimals, no sign. */
export function isCost(value: string): boolean {
  return /^\d{1,13}(\.\d{1,2})?$/.test(value.trim());
}

export function changeCost(
  locale: Locale,
  body: { branch_id: string | null; product_id: string; new_cost: string; reason: string },
): Promise<CostChange> {
  return fetchOne<CostChange>('/restaurant/stock/cost-changes', {
    locale,
    method: 'POST',
    body: {
      ...(body.branch_id ? { branch_id: body.branch_id } : {}),
      product_id: body.product_id,
      new_cost: body.new_cost.trim(),
      reason: body.reason.trim(),
    },
  });
}
