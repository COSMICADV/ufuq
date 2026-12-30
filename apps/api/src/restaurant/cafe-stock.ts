/**
 * The cafe — reading what choices do to recipes from the database.
 */

import type { TenantClient } from '@ufuq/db';

import { quantity } from '../warehouse/warehouse-rules.js';

import type { ChoiceRecipeLine } from './cafe-rules.js';
import { recipesOf } from './recipe-costs.js';
import { recipeFor } from './recipe-rules.js';

/** Every recipe line of these choices, grouped by choice. */
export async function choiceRecipesOf(
  tx: TenantClient,
  choiceIds: readonly string[],
): Promise<Map<string, ChoiceRecipeLine[]>> {
  const out = new Map<string, ChoiceRecipeLine[]>();
  const ids = [...new Set(choiceIds)];
  if (ids.length === 0) return out;
  const rows = await tx.menuChoiceRecipeLine.findMany({
    where: { choiceId: { in: ids } },
    orderBy: { sortOrder: 'asc' },
    select: { choiceId: true, productId: true, quantity: true, replacesProductId: true },
  });
  for (const row of rows) {
    const list = out.get(row.choiceId) ?? [];
    list.push({
      choiceId: row.choiceId,
      productId: row.productId,
      quantity: quantity(row.quantity),
      replacesProductId: row.replacesProductId,
    });
    out.set(row.choiceId, list);
  }
  // A combo's part is a dish of the menu: it is made with that dish's own recipe.
  const dishes = await tx.menuOptionChoice.findMany({
    where: { id: { in: ids }, menuItemId: { not: null } },
    select: { id: true, menuItemId: true, sizeId: true },
  });
  const recipes = await recipesOf(
    tx,
    dishes.map((d) => d.menuItemId ?? ''),
  );
  for (const dish of dishes) {
    const list = out.get(dish.id) ?? [];
    for (const line of recipeFor(recipes.get(dish.menuItemId ?? '') ?? [], dish.sizeId))
      list.push({
        choiceId: dish.id,
        productId: line.productId,
        quantity: line.quantity,
        replacesProductId: null,
      });
    out.set(dish.id, list);
  }
  return out;
}
