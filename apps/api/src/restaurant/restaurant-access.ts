/**
 * Who the caller is in the restaurant — the owner, or one employee with one
 * role in one branch — asked first by every restaurant route. Branch
 * isolation is enforced here: a staff member's branch is decided by their
 * restaurant record, never by what the request names.
 */

import type { TenantClient } from '@ufuq/db';

import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { ERROR_CODES } from '../common/errors.js';
import { fieldError, notFound } from '../company-structure/tenant-scoped.service.js';

import {
  ACTIONS,
  isPosActivity,
  OWNER_ROLES,
  RESTAURANT_ACTIVITY,
  roleAllows,
} from './restaurant-rules.js';
import type { PosActivity, RestaurantAction, RestaurantRoleKey } from './restaurant-rules.js';

export interface RestaurantAccess {
  /** A restaurant or a supermarket: both share branches, the team, payment methods and shifts. */
  readonly enabled: boolean;
  /** Null when the company is neither. */
  readonly activity: PosActivity | null;
  readonly owner: boolean;
  readonly employeeId: string | null;
  /** Null for the owner, and for an employee who is not on the restaurant team. */
  readonly role: RestaurantRoleKey | null;
  /** The staff member's own branch; null for the owner (who chooses one). */
  readonly branchId: string | null;
}

/**
 * The restaurant's own routes (orders, kitchen, menu, tables, the restaurant
 * shift screens): only a restaurant has them. A supermarket — or any other
 * company — reads as disabled here, exactly as before supermarkets existed.
 */
export async function resolveAccess(tx: TenantClient, ctx: AuthContext): Promise<RestaurantAccess> {
  const access = await resolvePosAccess(tx, ctx);
  if (access.activity === RESTAURANT_ACTIVITY) return access;
  return {
    enabled: false,
    activity: null,
    owner: false,
    employeeId: ctx.callerEmployeeId,
    role: null,
    branchId: null,
  };
}

/**
 * The sales base a restaurant and a supermarket share: branches, the team,
 * payment methods and reasons (and, for the supermarket, its shifts).
 */
export async function resolvePosAccess(
  tx: TenantClient,
  ctx: AuthContext,
): Promise<RestaurantAccess> {
  const company = await tx.company.findUnique({
    where: { id: ctx.companyId },
    select: { businessActivity: true },
  });
  const activity = isPosActivity(company?.businessActivity) ? company.businessActivity : null;
  const enabled = activity !== null;
  const owner = enabled && OWNER_ROLES.includes(ctx.roleKey);
  if (!enabled || owner || !ctx.callerEmployeeId) {
    return {
      enabled,
      activity,
      owner,
      employeeId: ctx.callerEmployeeId,
      role: null,
      branchId: null,
    };
  }
  const staff = await tx.restaurantStaff.findFirst({
    where: {
      employeeId: ctx.callerEmployeeId,
      active: true,
      employee: { status: 'active', deletedAt: null },
      branch: { archivedAt: null },
    },
    select: { role: true, branchId: true },
  });
  return {
    enabled,
    activity,
    owner,
    employeeId: ctx.callerEmployeeId,
    role: staff?.role ?? null,
    branchId: staff?.branchId ?? null,
  };
}

function forbidden(): AppException {
  return new AppException(ERROR_CODES.FORBIDDEN, 403);
}

/** The restaurant's own actions (orders, kitchen, menu, tables) exist only in a restaurant. */
export function can(access: RestaurantAccess, action: RestaurantAction): boolean {
  if (!access.enabled || access.activity !== RESTAURANT_ACTIVITY) return false;
  if (access.owner) return true;
  return access.role !== null && roleAllows(access.role, action);
}

/** The actions the caller holds, for the screens (the server checks again on every call). */
export function actionsOf(access: RestaurantAccess): RestaurantAction[] {
  return ACTIONS.filter((action) => can(access, action));
}

/** 404 for a company that is not a restaurant; 403 without the action. */
export function requireAction(access: RestaurantAccess, action: RestaurantAction): void {
  if (!access.enabled) throw notFound();
  if (!can(access, action)) throw forbidden();
}

/**
 * The owner only. `shared` marks the sales base a supermarket uses too
 * (branches, the team, payment methods, reasons); everything else is the
 * restaurant's own and answers 404 elsewhere.
 */
export function requireOwner(access: RestaurantAccess, shared = false): void {
  if (!access.enabled) throw notFound();
  if (!shared && access.activity !== RESTAURANT_ACTIVITY) throw notFound();
  if (!access.owner) throw forbidden();
}

/**
 * The branch this request works in. Staff always get their own branch (a
 * different branch named in the request is a 404, as if it did not exist);
 * the owner must name an existing, open branch of the company.
 */
export async function resolveBranch(
  tx: TenantClient,
  access: RestaurantAccess,
  requested: string | undefined,
): Promise<string> {
  if (!access.owner) {
    if (!access.branchId) throw forbidden();
    if (requested && requested !== access.branchId) throw notFound();
    return access.branchId;
  }
  if (!requested) {
    // The owner's only open branch is chosen for them; with several, they must say which.
    const branches = await tx.restaurantBranch.findMany({
      where: { archivedAt: null },
      select: { id: true },
      take: 2,
    });
    if (branches.length === 1 && branches[0]) return branches[0].id;
    throw fieldError({ branch_id: ['required'] });
  }
  const branch = await tx.restaurantBranch.findFirst({
    where: { id: requested, archivedAt: null },
    select: { id: true },
  });
  if (!branch) throw notFound();
  return branch.id;
}
