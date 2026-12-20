/**
 * 1to1OS Business — the cafe: the pure rules of the counter, the bar and the
 * stock behind them. No database here, so each rule is tested on its own.
 *
 *   - Choice groups: an item offers named groups of choices with rules (at
 *     least, at most). A sold line names its choices; the server checks them
 *     against the groups as they are now and prices them.
 *   - A choice may change the recipe of the unit it is chosen for: it adds a
 *     product, or puts it in place of one of the recipe's products (oat milk
 *     in place of full-fat milk), so stock and cost follow what was made.
 *   - A line is made at its station; an order is ready once every line is.
 *   - Waste, batch prep and stock counts move stock with a reason.
 */

import { Decimal } from '@ufuq/money';

import { recipeFor } from './recipe-rules.js';
import type { RecipeLine } from './recipe-rules.js';

export const CHOICE_GROUP_MAX_CHOICES = 30;
export const ITEM_GROUPS_MAX = 10;
export const WASTE_REASONS = ['spilled', 'remade', 'expired', 'tasting', 'other'] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

// ---------------------------------------------------------------------------
// Choice groups
// ---------------------------------------------------------------------------

export interface ChoiceRule {
  readonly id: string;
  readonly name: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  readonly choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: Decimal;
    readonly available: boolean;
  }[];
}

export interface ChosenChoice {
  readonly groupId: string;
  readonly group: string;
  readonly choiceId: string;
  readonly name: string;
  readonly price: Decimal;
}

/** Why a set of choices cannot be sold, naming the group when it is one group's fault. */
export type ChoiceProblem =
  | { readonly problem: 'invalid' }
  | { readonly problem: 'not_active'; readonly groupId: string }
  | { readonly problem: 'too_few' | 'too_many'; readonly groupId: string };

/**
 * Check the chosen ids against the item's groups, in the groups' order.
 * A choice may be chosen once; an id from no group of this item is invalid.
 */
export function checkChoices(
  groups: readonly ChoiceRule[],
  chosenIds: readonly string[],
): { readonly chosen: ChosenChoice[] } | ChoiceProblem {
  if (new Set(chosenIds).size !== chosenIds.length) return { problem: 'invalid' };
  const known = new Map<string, ChosenChoice & { readonly available: boolean }>();
  for (const group of groups) {
    for (const choice of group.choices) {
      known.set(choice.id, {
        groupId: group.id,
        group: group.name,
        choiceId: choice.id,
        name: choice.name,
        price: choice.price,
        available: choice.available,
      });
    }
  }
  const picked = [];
  for (const id of chosenIds) {
    const choice = known.get(id);
    if (!choice) return { problem: 'invalid' };
    if (!choice.available) return { problem: 'not_active', groupId: choice.groupId };
    picked.push(choice);
  }
  const chosen: ChosenChoice[] = [];
  for (const group of groups) {
    const mine = picked.filter((c) => c.groupId === group.id);
    if (mine.length < group.minChoices) return { problem: 'too_few', groupId: group.id };
    if (mine.length > group.maxChoices) return { problem: 'too_many', groupId: group.id };
    // In the group's own order, so tickets read the same way every time.
    const order = new Map(group.choices.map((c, i) => [c.id, i]));
    mine.sort((a, b) => (order.get(a.choiceId) ?? 0) - (order.get(b.choiceId) ?? 0));
    for (const c of mine)
      chosen.push({
        groupId: c.groupId,
        group: c.group,
        choiceId: c.choiceId,
        name: c.name,
        price: c.price,
      });
  }
  return { chosen };
}

/** Group rules as the owner sets them: at least ≤ at most, at most ≥ 1. */
export function groupRuleProblem(minChoices: number, maxChoices: number): string | null {
  if (!Number.isInteger(minChoices) || !Number.isInteger(maxChoices)) return 'invalid';
  if (maxChoices < 1 || minChoices < 0 || maxChoices > 20) return 'invalid';
  if (minChoices > maxChoices) return 'min_above_max';
  return null;
}

// ---------------------------------------------------------------------------
// VAT included in menu prices
// ---------------------------------------------------------------------------

const MONEY = 2;

/** The VAT inside a VAT-inclusive amount: amount × rate ÷ (100 + rate), rounded once. */
export function taxInside(amount: Decimal, ratePercent: Decimal): Decimal {
  if (!ratePercent.isPositive()) return Decimal.zero(MONEY);
  const rate = ratePercent.rescale(MONEY);
  return amount
    .rescale(8)
    .multiply(rate, 'none')
    .divide(rate.add(Decimal.parse('100', MONEY)), 'nearest')
    .rescale(MONEY, 'nearest');
}

// ---------------------------------------------------------------------------
// Recipes with choices
// ---------------------------------------------------------------------------

export interface ChoiceRecipeLine {
  readonly choiceId: string;
  readonly productId: string;
  /** Per one unit of the item it is chosen for. */
  readonly quantity: Decimal;
  /** That product's recipe line is left out of this unit. */
  readonly replacesProductId: string | null;
}

/**
 * The recipe one unit is made with once its choices are applied: the item's
 * recipe for its size, without the products a choice replaces, plus what
 * each choice adds. Quantities of the same product are added together.
 */
export function unitRecipe(
  recipe: readonly RecipeLine[],
  sizeId: string | null,
  choiceIds: readonly string[],
  choiceLines: ReadonlyMap<string, readonly ChoiceRecipeLine[]>,
): RecipeLine[] {
  const extras = choiceIds.flatMap((id) => choiceLines.get(id) ?? []);
  const replaced = new Set(
    extras.map((l) => l.replacesProductId).filter((p): p is string => p !== null),
  );
  const out = new Map<string, Decimal>();
  for (const line of recipeFor(recipe, sizeId)) {
    if (replaced.has(line.productId)) continue;
    out.set(line.productId, (out.get(line.productId) ?? zeroQ()).add(line.quantity));
  }
  for (const line of extras) {
    out.set(line.productId, (out.get(line.productId) ?? zeroQ()).add(line.quantity));
  }
  return [...out].map(([productId, quantity]) => ({ sizeId, productId, quantity }));
}

function zeroQ(): Decimal {
  return Decimal.parse('0', 3);
}

/** Sum what many lines use, each line's unit recipe times its units. */
export function totalUse(
  lines: readonly { readonly recipe: readonly RecipeLine[]; readonly quantity: number }[],
): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const line of lines) {
    for (const r of line.recipe) {
      const used = r.quantity.multiplyByInteger(line.quantity);
      out.set(r.productId, (out.get(r.productId) ?? zeroQ()).add(used));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

/**
 * Where an order stands once lines are made: 'ready' when every line is,
 * 'preparing' when some are, else unchanged. Only a new or preparing order
 * moves; a ready one goes back to preparing when a line is unmarked.
 */
export function statusAfterMade(
  status: 'new' | 'preparing' | 'ready',
  lines: readonly { readonly made: boolean }[],
): 'new' | 'preparing' | 'ready' {
  const made = lines.filter((l) => l.made).length;
  if (lines.length > 0 && made === lines.length) return 'ready';
  if (made > 0) return 'preparing';
  return status === 'ready' ? 'preparing' : status;
}

// ---------------------------------------------------------------------------
// Batches and counts
// ---------------------------------------------------------------------------

/** What `batches` of a prep recipe use and make (quantities at scale 3, rounded once). */
export function batchUse(
  lines: readonly { readonly productId: string; readonly quantity: Decimal }[],
  yieldPerBatch: Decimal,
  batches: Decimal,
): { readonly use: Map<string, Decimal>; readonly made: Decimal } {
  const use = new Map<string, Decimal>();
  for (const line of lines) {
    const amount = line.quantity.rescale(6).multiply(batches, 'none').rescale(3, 'nearest');
    use.set(line.productId, (use.get(line.productId) ?? zeroQ()).add(amount));
  }
  return { use, made: yieldPerBatch.rescale(6).multiply(batches, 'none').rescale(3, 'nearest') };
}

/** The cost of one unit made: what went in, over what came out, to the piastre. */
export function unitCostOf(inputCost: Decimal, made: Decimal): Decimal {
  if (!made.isPositive()) return Decimal.zero(MONEY);
  return inputCost.rescale(6).divide(made, 'nearest').rescale(MONEY, 'nearest');
}

/** A count's gap: found − expected, and what it is worth at the unit cost (negative: missing). */
export function countGap(
  expected: Decimal,
  counted: Decimal,
  unitCost: Decimal,
): { readonly gap: Decimal; readonly value: Decimal } {
  const gap = counted.subtract(expected);
  return {
    gap,
    value: unitCost.rescale(5).multiply(gap, 'none').rescale(MONEY, 'nearest'),
  };
}
