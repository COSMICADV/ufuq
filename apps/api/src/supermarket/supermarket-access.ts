/**
 * Who the caller is in the supermarket — the owner, or one team member (a
 * cashier or a supervisor) in one branch. Built on the restaurant's access,
 * since both share branches and the team: a company that is not a
 * store (a supermarket, or a shop that sells from its till: retail,
 * clothing, perfume) answers 404 on every supermarket route.
 */

import type { TenantClient } from '@ufuq/db';

import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { ERROR_CODES } from '../common/errors.js';
import { notFound } from '../company-structure/tenant-scoped.service.js';
import { resolveBranch, resolvePosAccess } from '../restaurant/restaurant-access.js';
import type { RestaurantAccess } from '../restaurant/restaurant-access.js';
import { isStoreActivity, SUPERMARKET_ACTIVITY } from '../restaurant/restaurant-rules.js';
import type { StoreActivity } from '../restaurant/restaurant-rules.js';

import {
  isSupermarketRole,
  SUPERMARKET_ACTIONS,
  supermarketRoleAllows,
} from './supermarket-rules.js';
import type { SupermarketAction, SupermarketRole } from './supermarket-rules.js';

export interface SupermarketAccess {
  readonly enabled: boolean;
  /** Which kind of shop: the supermarket, or a shop that sells from its till. */
  readonly activity: StoreActivity | null;
  readonly owner: boolean;
  readonly role: SupermarketRole | null;
  /** The team member's own branch; null for the owner, who chooses one. */
  readonly branchId: string | null;
  readonly base: RestaurantAccess;
}

export async function resolveSupermarket(
  tx: TenantClient,
  ctx: AuthContext,
): Promise<SupermarketAccess> {
  const base = await resolvePosAccess(tx, ctx);
  const activity = isStoreActivity(base.activity) ? base.activity : null;
  const enabled = activity !== null;
  const role = isSupermarketRole(base.role) ? base.role : null;
  return {
    enabled,
    activity,
    owner: enabled && base.owner,
    role: enabled ? role : null,
    branchId: enabled ? base.branchId : null,
    base,
  };
}

/**
 * Who the caller is for buying (suppliers' orders, receiving and bills). A
 * store as above; and a restaurant or cafe too, where buying is the owner's
 * alone: a restaurant has no buyer or branch-manager role, and its team
 * (cashiers, waiters, the kitchen, baristas, riders) has no part in it.
 */
export async function resolveBuying(
  tx: TenantClient,
  ctx: AuthContext,
): Promise<SupermarketAccess> {
  const base = await resolvePosAccess(tx, ctx);
  if (base.activity !== null && isStoreActivity(base.activity)) return resolveSupermarket(tx, ctx);
  const enabled = base.activity !== null;
  return {
    enabled,
    activity: null,
    owner: enabled && base.owner,
    role: null,
    branchId: null,
    base,
  };
}

export function allows(access: SupermarketAccess, action: SupermarketAction): boolean {
  if (!access.enabled) return false;
  // Lots, expiry and markdowns are for food: the supermarket alone.
  if (action === 'fresh' && access.activity !== SUPERMARKET_ACTIVITY) return false;
  if (access.owner) return true;
  return supermarketRoleAllows(access.role, action);
}

export function actionsOf(access: SupermarketAccess): SupermarketAction[] {
  return SUPERMARKET_ACTIONS.filter((action) => allows(access, action));
}

/** 404 for a company that is not a supermarket; 403 without the action. */
export function requireAction(access: SupermarketAccess, action: SupermarketAction): void {
  if (!access.enabled) throw notFound();
  if (!allows(access, action)) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}

export function requireOwner(access: SupermarketAccess): void {
  if (!access.enabled) throw notFound();
  if (!access.owner) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}

/** Staff always work in their own branch; the owner names one (or has only one). */
export function branchFor(
  tx: TenantClient,
  access: SupermarketAccess,
  requested: string | undefined,
): Promise<string> {
  return resolveBranch(tx, access.base, requested);
}
