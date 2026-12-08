/**
 * The plan's user limit (the free plan's three users). Checked inside the
 * caller's own tenant transaction, before a user is added or reactivated, so
 * the count and the write see the same rows. A company with no subscription,
 * or a plan without a limit, is never limited.
 */

import type { TenantClient } from '@ufuq/db';

import { AppException } from '../common/app-exception.js';
import { ERROR_CODES } from '../common/errors.js';

export async function assertSeatAvailable(tx: TenantClient, companyId: string): Promise<void> {
  const subscription = await tx.companySubscription.findUnique({
    where: { companyId },
    select: { plan: { select: { maxUsers: true } } },
  });
  const limit = subscription?.plan.maxUsers ?? null;
  if (limit === null) return;
  const used = await tx.user.count({ where: { companyId, status: { in: ['active', 'invited'] } } });
  if (used >= limit) throw new AppException(ERROR_CODES.PLAN_USER_LIMIT, 409);
}
