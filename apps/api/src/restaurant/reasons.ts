/**
 * Phase R3 — the text a cancel or refund is recorded with: a reason from the
 * company's list (with an optional note after it), or free text when none
 * is chosen.
 */

import type { TenantClient } from '@ufuq/db';

import { fieldError } from '../company-structure/tenant-scoped.service.js';

import type { ReasonKind } from './payment-rules.js';

export async function resolveReason(
  tx: TenantClient,
  kind: ReasonKind,
  reasonId: string | undefined,
  note: string | null | undefined,
  field: string,
): Promise<{ id: string | null; text: string }> {
  const extra = note?.trim() ?? '';
  if (reasonId) {
    const reason = await tx.restaurantReason.findFirst({
      where: { id: reasonId, kind, active: true },
      select: { id: true, name: true },
    });
    if (!reason) throw fieldError({ reason_id: ['not_found'] });
    return { id: reason.id, text: extra ? `${reason.name} — ${extra}` : reason.name };
  }
  if (extra.length < 2) throw fieldError({ [field]: ['required'] });
  return { id: null, text: extra };
}
