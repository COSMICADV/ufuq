/**
 * The cafe — reading what choices do to recipes from the database.
 */

import type { TenantClient } from '@ufuq/db';

import { quantity } from '../warehouse/warehouse-rules.js';

import type { ChoiceRecipeLine } from './cafe-rules.js';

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
  return out;
}
