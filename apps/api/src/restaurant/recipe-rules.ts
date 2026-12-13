/**
 * 1to1OS Business — Restaurants & Cafés, phase R2: recipes and costing.
 *
 * Pure rules, no database: which recipe a sold line uses, how much of each
 * product an order consumes, and what a dish costs.
 *
 *   - A recipe line is "this much of this product per one unit of the item".
 *     Lines without a size are the item's recipe. A size that has lines of
 *     its own uses only those (a large coffee is its own recipe, not the
 *     small one plus extra); a size without lines uses the item's recipe.
 *   - Quantities are in the product's own unit (DECIMAL(15,3)); costs are
 *     money (DECIMAL(15,2)). Cost is worked out at a finer scale and rounded
 *     once, at the end, to the nearest cent.
 */

import { Decimal } from '@ufuq/money';

export const RECIPE_QUANTITY_SCALE = 3;
export const RECIPE_MONEY_SCALE = 2;
/** Working scale for cost: money (2) + quantity (3), so no product is rounded early. */
const COST_WORK_SCALE = RECIPE_MONEY_SCALE + RECIPE_QUANTITY_SCALE;
export const RECIPE_LINES_MAX = 60;

export interface RecipeLine {
  readonly sizeId: string | null;
  readonly productId: string;
  /** Per one unit of the menu item, in the product's unit. */
  readonly quantity: Decimal;
}

export interface SoldLine {
  readonly itemId: string;
  readonly sizeId: string | null;
  /** Units sold. */
  readonly quantity: number;
}

/** The recipe one unit of this item, in this size, is made with. */
export function recipeFor(lines: readonly RecipeLine[], sizeId: string | null): RecipeLine[] {
  if (sizeId !== null) {
    const own = lines.filter((l) => l.sizeId === sizeId);
    if (own.length > 0) return own;
  }
  return lines.filter((l) => l.sizeId === null);
}

/**
 * How much of each product these sold lines consume, summed per product.
 * Lines whose item has no recipe consume nothing.
 */
export function consumption(
  sold: readonly SoldLine[],
  recipes: ReadonlyMap<string, readonly RecipeLine[]>,
): Map<string, Decimal> {
  const total = new Map<string, Decimal>();
  for (const line of sold) {
    for (const r of recipeFor(recipes.get(line.itemId) ?? [], line.sizeId)) {
      const used = r.quantity.multiplyByInteger(line.quantity);
      const before = total.get(r.productId);
      total.set(r.productId, before ? before.add(used) : used);
    }
  }
  return total;
}

/**
 * The ingredient cost of `units` of one recipe at these unit costs, rounded
 * once to the cent. Null when the recipe is empty (cost unknown, not zero).
 * A product without a known cost counts as zero.
 */
export function recipeCost(
  recipe: readonly RecipeLine[],
  units: number,
  unitCost: ReadonlyMap<string, Decimal>,
): Decimal | null {
  if (recipe.length === 0) return null;
  let sum = Decimal.parse('0', COST_WORK_SCALE);
  for (const r of recipe) {
    const cost = unitCost.get(r.productId);
    if (!cost) continue;
    sum = sum.add(cost.rescale(COST_WORK_SCALE).multiply(r.quantity));
  }
  return sum.multiplyByInteger(units).rescale(RECIPE_MONEY_SCALE, 'nearest');
}

/**
 * The gross margin of a price over a cost, as a percentage with one decimal
 * ("62.5"). Null when either is unknown or the price is zero.
 */
export function marginPercent(price: Decimal, cost: Decimal | null): string | null {
  if (cost === null || price.isZero()) return null;
  const profit = price.subtract(cost).rescale(4);
  return profit.multiplyByInteger(100).divide(price, 'nearest').rescale(1, 'nearest').toString();
}

/**
 * The company-wide average cost of a product: its stock value across all
 * locations over its total quantity; the product's own cost price when it
 * has no stock anywhere.
 */
export function averageCost(
  balances: readonly { readonly quantity: Decimal; readonly averageCost: Decimal }[],
  costPrice: Decimal,
): Decimal {
  let qty = Decimal.parse('0', RECIPE_QUANTITY_SCALE);
  let value = Decimal.parse('0', COST_WORK_SCALE);
  for (const b of balances) {
    if (!b.quantity.isPositive()) continue;
    qty = qty.add(b.quantity);
    value = value.add(b.averageCost.rescale(COST_WORK_SCALE).multiply(b.quantity));
  }
  if (!qty.isPositive()) return costPrice;
  return value.divide(qty, 'nearest').rescale(RECIPE_MONEY_SCALE, 'nearest');
}
