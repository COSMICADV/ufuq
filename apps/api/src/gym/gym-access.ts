/**
 * Who may do what in a gym. Only a company whose activity is fitness has the
 * gym (others answer 404); the owner may do everything; staff by their gym
 * role (front desk or coach).
 */
import type { TenantClient } from '@ufuq/db';

import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { ERROR_CODES } from '../common/errors.js';
import { notFound } from '../company-structure/tenant-scoped.service.js';
import { OWNER_ROLES } from '../restaurant/restaurant-rules.js';

import { GYM_ACTIONS, GYM_ACTIVITY, GYM_ROLES, ROLE_ACTIONS } from './gym-rules.js';
import type { GymAction, GymRole } from './gym-rules.js';

export interface GymAccess {
  readonly enabled: boolean;
  readonly owner: boolean;
  readonly role: GymRole | null;
  readonly employeeId: string | null;
  readonly actions: readonly GymAction[];
  readonly currency: string;
  readonly timeZone: string;
}

export async function resolveGym(tx: TenantClient, ctx: AuthContext): Promise<GymAccess> {
  const company = await tx.company.findUniqueOrThrow({
    where: { id: ctx.companyId },
    select: { businessActivity: true, currency: true, timezone: true },
  });
  const enabled = company.businessActivity === GYM_ACTIVITY;
  const owner = enabled && OWNER_ROLES.includes(ctx.roleKey);
  let role: GymRole | null = null;
  if (enabled && !owner && ctx.callerEmployeeId) {
    const staff = await tx.gymStaff.findUnique({
      where: { employeeId: ctx.callerEmployeeId },
      select: { role: true },
    });
    if (staff && (GYM_ROLES as readonly string[]).includes(staff.role))
      role = staff.role as GymRole;
  }
  const actions: readonly GymAction[] = owner ? GYM_ACTIONS : role ? ROLE_ACTIONS[role] : [];
  return {
    enabled,
    owner,
    role,
    employeeId: ctx.callerEmployeeId,
    actions,
    currency: company.currency,
    timeZone: company.timezone,
  };
}

/** 404 for a company without a gym, 403 for someone the gym has not given this. */
export function requireGym(access: GymAccess, action: GymAction): void {
  if (!access.enabled) throw notFound();
  if (!access.actions.includes(action)) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}
