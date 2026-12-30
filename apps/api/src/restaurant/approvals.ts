/**
 * Approval at a till, shared by the restaurant's POS and the store's till:
 * a supervisor of the branch, or the owner, picks their name and types their
 * PIN. Whether an action needs one is each till's own rule; who may give one,
 * how it is checked and when a PIN locks are decided here only.
 */

import { hashPassword, verifyPassword } from '@ufuq/auth';
import type { TenantClient } from '@ufuq/db';
import type { Redis } from 'ioredis';

import type { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import type { RequestOrigin } from '../common/request-context.js';
import { fieldError } from '../company-structure/tenant-scoped.service.js';

import type { ApprovalDto, SetPinDto } from './approvals.dto.js';
import { OWNER_ROLES } from './restaurant-rules.js';

/** After this many wrong PINs a PIN is locked for PIN_LOCK_SECONDS. */
const PIN_ATTEMPTS = 5;
const PIN_LOCK_SECONDS = 15 * 60;

const APPROVER_ROLES = ['supervisor', 'branch_manager'] as const;

export interface Approver {
  readonly user_id: string;
  readonly name: string;
  /** The branch they approve in; null for the owner, who approves everywhere. */
  readonly branch_id: string | null;
}

function pinKey(companyId: string, userId: string, kind: 'fail' | 'lock'): string {
  return `pos:pin-${kind}:${companyId}:${userId}`;
}

/** Everyone with a PIN who may approve at the branch (every branch when null). */
export async function approversOf(tx: TenantClient, branchId: string | null): Promise<Approver[]> {
  const pins = await tx.posPin.findMany({ select: { userId: true } });
  const withPin = new Set(pins.map((p) => p.userId));
  const supervisors = await tx.restaurantStaff.findMany({
    where: {
      role: { in: [...APPROVER_ROLES] },
      active: true,
      ...(branchId ? { branchId } : {}),
      employee: { status: 'active', deletedAt: null, userId: { not: null } },
      branch: { archivedAt: null },
    },
    select: {
      branchId: true,
      employee: { select: { firstName: true, lastName: true, userId: true } },
    },
  });
  const owners = await tx.user.findMany({
    where: { status: 'active', role: { key: { in: [...OWNER_ROLES] } } },
    select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
  });
  return [
    ...supervisors.flatMap((s) =>
      s.employee.userId !== null && withPin.has(s.employee.userId)
        ? [
            {
              user_id: s.employee.userId,
              name: `${s.employee.firstName} ${s.employee.lastName}`.trim(),
              branch_id: s.branchId,
            },
          ]
        : [],
    ),
    ...owners
      .filter((o) => withPin.has(o.id))
      .map((o) => ({
        user_id: o.id,
        name: o.employee ? `${o.employee.firstName} ${o.employee.lastName}`.trim() : o.email,
        branch_id: null,
      })),
  ];
}

/** The caller sets the PIN they approve with, confirming their password. */
export async function savePin(
  tx: TenantClient,
  ctx: AuthContext,
  audit: AuditDispatcher,
  dto: SetPinDto,
  origin: RequestOrigin,
): Promise<void> {
  const user = await tx.user.findUnique({
    where: { id: ctx.userId },
    select: { passwordHash: true },
  });
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, dto.password)))
    throw fieldError({ password: ['invalid'] });
  const pinHash = await hashPassword(dto.pin);
  await tx.posPin.upsert({
    where: { userId: ctx.userId },
    create: { userId: ctx.userId, companyId: ctx.companyId, pinHash },
    update: { pinHash },
  });
  await audit.record(tx, {
    companyId: ctx.companyId,
    userId: ctx.userId,
    action: 'POS_PIN_CHANGED',
    entityType: 'user',
    entityId: ctx.userId,
    ipAddress: origin.ipAddress,
    userAgent: origin.userAgent,
  });
}

/** Check an approval given by PIN. Returns the approver's user id, or refuses. */
export async function checkApproval(
  tx: TenantClient,
  redis: Redis,
  companyId: string,
  branchId: string,
  approval: ApprovalDto | undefined,
): Promise<string> {
  if (!approval) throw fieldError({ approval: ['required'] });
  const lockKey = pinKey(companyId, approval.user_id, 'lock');
  if ((await redis.ttl(lockKey)) > 0) throw fieldError({ approval: ['locked'] });
  const pin = await tx.posPin.findUnique({
    where: { userId: approval.user_id },
    select: { pinHash: true },
  });
  const allowed = pin !== null && (await mayApprove(tx, approval.user_id, branchId));
  const valid = allowed && pin !== null && (await verifyPassword(pin.pinHash, approval.pin));
  if (!valid) {
    // Wrong PINs are counted per approver over a window; the fifth locks the PIN.
    const failKey = pinKey(companyId, approval.user_id, 'fail');
    const count = await redis.incr(failKey);
    if (count === 1) await redis.expire(failKey, PIN_LOCK_SECONDS);
    if (count >= PIN_ATTEMPTS) {
      await redis.incr(lockKey);
      await redis.expire(lockKey, PIN_LOCK_SECONDS);
    }
    throw fieldError({ approval: ['invalid'] });
  }
  return approval.user_id;
}

/** The owner, or an active supervisor of this branch. */
async function mayApprove(tx: TenantClient, userId: string, branchId: string): Promise<boolean> {
  const user = await tx.user.findFirst({
    where: { id: userId, status: 'active' },
    select: { role: { select: { key: true } }, employee: { select: { id: true } } },
  });
  if (!user) return false;
  if (OWNER_ROLES.includes(user.role.key)) return true;
  if (!user.employee) return false;
  const staff = await tx.restaurantStaff.findFirst({
    where: {
      employeeId: user.employee.id,
      role: { in: [...APPROVER_ROLES] },
      active: true,
      branchId,
      employee: { status: 'active', deletedAt: null },
    },
    select: { employeeId: true },
  });
  return staff !== null;
}
