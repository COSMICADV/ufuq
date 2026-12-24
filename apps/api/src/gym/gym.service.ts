/**
 * 1to1OS Business — fitness centers (gyms): plans, members and their
 * memberships, the front desk's check-ins, and weekly classes with bookings.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { calendarDateIn, formatCalendarDate } from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  isUniqueViolation,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { money } from '../restaurant/restaurant-rules.js';
import { normalizePhone } from '../supermarket/customer-rules.js';

import { requireGym, resolveGym } from './gym-access.js';
import type { GymAccess } from './gym-access.js';
import {
  addDays,
  bookingProblem,
  endsOn,
  pickForCheckin,
  sessions,
  standingOn,
  visitsLeft,
} from './gym-rules.js';
import type { GymAction, GymRole, Standing } from './gym-rules.js';
import type {
  BookDto,
  CancelMembershipDto,
  ClassDto,
  MemberDto,
  PlanDto,
  SellDto,
} from './gym.dto.js';

// --- Payloads -------------------------------------------------------------------------

export interface GymMePayload {
  readonly enabled: boolean;
  readonly owner: boolean;
  readonly role: GymRole | null;
  readonly actions: readonly GymAction[];
  readonly currency: string;
  readonly time_zone: string;
  readonly today: string;
}

export interface PlanPayload {
  readonly id: string;
  readonly name: string;
  readonly kind: 'period' | 'visits';
  readonly days: number;
  readonly visits: number | null;
  readonly price: string;
  readonly active: boolean;
}

export interface MembershipPayload {
  readonly id: string;
  readonly plan_name: string;
  readonly kind: 'period' | 'visits';
  readonly starts_on: string;
  readonly ends_on: string;
  readonly visits: number | null;
  readonly visits_left: number | null;
  readonly price: string;
  readonly paid_by: 'cash' | 'card';
  readonly standing: Standing;
  readonly created_at: string;
  readonly cancel_reason: string | null;
}

export interface MemberRow {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  /** Linked to their own 1to1OS login (they have the member's screens and a door code). */
  readonly has_account: boolean;
  /** The membership the desk would check in on today, or the latest one. */
  readonly current: MembershipPayload | null;
}

export interface MemberPayload extends MemberRow {
  readonly notes: string | null;
  readonly memberships: readonly MembershipPayload[];
  readonly checkins: readonly { readonly at: string; readonly plan_name: string }[];
  readonly bookings: readonly {
    readonly id: string;
    readonly class_name: string;
    readonly on_date: string;
    readonly starts_at: string;
    readonly status: string;
  }[];
}

export interface CheckinPayload {
  readonly id: string;
  readonly member: { readonly id: string; readonly name: string; readonly phone: string };
  readonly membership: MembershipPayload;
  readonly at: string;
  /** The member was already in today on this membership: no visit was used. */
  readonly again: boolean;
}

export interface ClassPayload {
  readonly id: string;
  readonly name: string;
  readonly coach: { readonly id: string; readonly name: string } | null;
  readonly weekday: number;
  readonly starts_at: string;
  readonly minutes: number;
  readonly capacity: number;
  readonly active: boolean;
}

export interface SessionPayload {
  readonly class: ClassPayload;
  readonly on_date: string;
  readonly booked: number;
}

export interface BookingPayload {
  readonly id: string;
  readonly member: { readonly id: string; readonly name: string; readonly phone: string };
  readonly status: 'booked' | 'attended' | 'cancelled';
}

export interface StaffPayload {
  readonly employee_id: string;
  readonly name: string;
  readonly role: GymRole | null;
}

export interface DashboardPayload {
  readonly today: string;
  readonly checkins_today: number;
  readonly active_members: number;
  readonly sales_today: { readonly count: number; readonly cash: string; readonly card: string };
  readonly expiring: readonly {
    readonly member: { readonly id: string; readonly name: string; readonly phone: string };
    readonly plan_name: string;
    readonly ends_on: string;
    readonly visits_left: number | null;
  }[];
  readonly classes_today: readonly SessionPayload[];
}

// --- Helpers --------------------------------------------------------------------------

const day = (d: Date): string => d.toISOString().slice(0, 10);
const asDate = (s: string): Date => new Date(`${s}T00:00:00Z`);

type MembershipRow = {
  id: string;
  planName: string;
  kind: string;
  startsOn: Date;
  endsOn: Date;
  visits: number | null;
  visitsUsed: number;
  price: { toString(): string };
  paidBy: string;
  status: string;
  createdAt: Date;
  cancelReason: string | null;
};

function facts(m: MembershipRow) {
  return {
    status: m.status,
    kind: m.kind,
    startsOn: day(m.startsOn),
    endsOn: day(m.endsOn),
    visits: m.visits,
    visitsUsed: m.visitsUsed,
  };
}

function membershipPayload(m: MembershipRow, today: string): MembershipPayload {
  const f = facts(m);
  return {
    id: m.id,
    plan_name: m.planName,
    kind: m.kind === 'visits' ? 'visits' : 'period',
    starts_on: f.startsOn,
    ends_on: f.endsOn,
    visits: m.visits,
    visits_left: visitsLeft(f),
    price: money(m.price).toString(),
    paid_by: m.paidBy === 'card' ? 'card' : 'cash',
    standing: standingOn(f, today),
    created_at: m.createdAt.toISOString(),
    cancel_reason: m.cancelReason,
  };
}

/** The membership the desk shows for a member: the one in use today, else the latest. */
function currentOf(rows: readonly MembershipRow[], today: string): MembershipPayload | null {
  const pick = pickForCheckin(
    rows.map((r) => ({ ...facts(r), row: r })),
    today,
  );
  if ('use' in pick) return membershipPayload(pick.use.row, today);
  const latest = [...rows].sort((a, b) => b.endsOn.getTime() - a.endsOn.getTime())[0];
  return latest ? membershipPayload(latest, today) : null;
}

const MEMBERSHIP_SELECT = {
  id: true,
  planName: true,
  kind: true,
  startsOn: true,
  endsOn: true,
  visits: true,
  visitsUsed: true,
  price: true,
  paidBy: true,
  status: true,
  createdAt: true,
  cancelReason: true,
} as const;

@Injectable()
export class GymService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  private todayOf(access: GymAccess): string {
    return formatCalendarDate(calendarDateIn(new Date(), access.timeZone));
  }

  private async gate(
    tx: TenantClient,
    ctx: AuthContext,
    action: GymAction,
  ): Promise<GymAccess & { today: string }> {
    const access = await resolveGym(tx, ctx);
    requireGym(access, action);
    return { ...access, today: this.todayOf(access) };
  }

  me(ctx: AuthContext): Promise<GymMePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveGym(tx, ctx);
      return {
        enabled: access.enabled,
        owner: access.owner,
        role: access.role,
        actions: access.actions,
        currency: access.currency,
        time_zone: access.timeZone,
        today: this.todayOf(access),
      };
    });
  }

  // --- The team ----------------------------------------------------------------------

  private async staffList(tx: TenantClient): Promise<StaffPayload[]> {
    const [employees, staff] = await Promise.all([
      tx.employee.findMany({
        where: { status: 'active', deletedAt: null },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
        select: { id: true, firstName: true, lastName: true },
      }),
      tx.gymStaff.findMany({ select: { employeeId: true, role: true } }),
    ]);
    const roles = new Map(staff.map((s) => [s.employeeId, s.role as GymRole]));
    return employees.map((e) => ({
      employee_id: e.id,
      name: `${e.firstName} ${e.lastName}`.trim(),
      role: roles.get(e.id) ?? null,
    }));
  }

  staff(ctx: AuthContext): Promise<StaffPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'setup');
      return this.staffList(tx);
    });
  }

  setStaff(
    ctx: AuthContext,
    employeeId: string,
    role: GymRole | null,
    origin: RequestOrigin,
  ): Promise<StaffPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'setup');
      const employee = await tx.employee.findFirst({
        where: { id: employeeId, deletedAt: null },
        select: { id: true },
      });
      if (!employee) throw notFound();
      const before = await tx.gymStaff.findUnique({ where: { employeeId } });
      if (role === null) await tx.gymStaff.deleteMany({ where: { employeeId } });
      else
        await tx.gymStaff.upsert({
          where: { employeeId },
          create: { employeeId, companyId: ctx.companyId, role },
          update: { role },
        });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'GYM_SETTINGS_CHANGED',
        entityType: 'gym_staff',
        entityId: employeeId,
        oldValues: { role: before?.role ?? null },
        newValues: { role },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.staffList(tx);
    });
  }

  // --- Plans -------------------------------------------------------------------------

  private async planList(tx: TenantClient): Promise<PlanPayload[]> {
    const rows = await tx.gymPlan.findMany({
      orderBy: [{ active: 'desc' }, { sortOrder: 'asc' }, { price: 'asc' }],
    });
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind === 'visits' ? 'visits' : 'period',
      days: p.days,
      visits: p.visits,
      price: money(p.price).toString(),
      active: p.active,
    }));
  }

  plans(ctx: AuthContext): Promise<PlanPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'members');
      return this.planList(tx);
    });
  }

  savePlan(
    ctx: AuthContext,
    id: string | null,
    dto: PlanDto,
    origin: RequestOrigin,
  ): Promise<PlanPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'setup');
      const price = money(dto.price);
      if (price.isNegative()) throw fieldError({ price: ['invalid'] });
      const data = {
        name: dto.name,
        kind: dto.kind,
        days: dto.days,
        visits: dto.kind === 'visits' ? (dto.visits ?? null) : null,
        price: price.toString(),
        active: dto.active ?? true,
      };
      if (data.kind === 'visits' && data.visits === null)
        throw fieldError({ visits: ['required'] });
      let before: {
        name: string;
        kind: string;
        days: number;
        visits: number | null;
        price: string;
        active: boolean;
      } | null = null;
      const planId = id ?? generateId();
      if (id) {
        const found = await tx.gymPlan.findFirst({ where: { id } });
        if (!found) throw notFound();
        before = {
          name: found.name,
          kind: found.kind,
          days: found.days,
          visits: found.visits,
          price: money(found.price).toString(),
          active: found.active,
        };
        await tx.gymPlan.update({ where: { id }, data });
      } else {
        await tx.gymPlan.create({ data: { id: planId, companyId: ctx.companyId, ...data } });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'GYM_SETTINGS_CHANGED',
        entityType: 'gym_plan',
        entityId: planId,
        ...(before ? { oldValues: before } : {}),
        newValues: data,
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.planList(tx);
    });
  }

  // --- Classes -----------------------------------------------------------------------

  private async classList(tx: TenantClient, onlyActive: boolean): Promise<ClassPayload[]> {
    const rows = await tx.gymClass.findMany({
      where: onlyActive ? { active: true } : {},
      orderBy: [{ weekday: 'asc' }, { startsAt: 'asc' }],
    });
    const coachIds = [...new Set(rows.map((r) => r.coachId).filter((c): c is string => !!c))];
    const coaches = coachIds.length
      ? await tx.employee.findMany({
          where: { id: { in: coachIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const names = new Map(coaches.map((c) => [c.id, `${c.firstName} ${c.lastName}`.trim()]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      coach: r.coachId ? { id: r.coachId, name: names.get(r.coachId) ?? '' } : null,
      weekday: r.weekday,
      starts_at: r.startsAt,
      minutes: r.minutes,
      capacity: r.capacity,
      active: r.active,
    }));
  }

  classes(ctx: AuthContext): Promise<ClassPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'setup');
      return this.classList(tx, false);
    });
  }

  saveClass(
    ctx: AuthContext,
    id: string | null,
    dto: ClassDto,
    origin: RequestOrigin,
  ): Promise<ClassPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'setup');
      if (dto.coach_id) {
        const coach = await tx.employee.findFirst({
          where: { id: dto.coach_id, deletedAt: null },
          select: { id: true },
        });
        if (!coach) throw fieldError({ coach_id: ['not_found'] });
      }
      const data = {
        name: dto.name,
        coachId: dto.coach_id ?? null,
        weekday: dto.weekday,
        startsAt: dto.starts_at,
        minutes: dto.minutes,
        capacity: dto.capacity,
        active: dto.active ?? true,
      };
      const classId = id ?? generateId();
      if (id) {
        const found = await tx.gymClass.findFirst({ where: { id }, select: { id: true } });
        if (!found) throw notFound();
        await tx.gymClass.update({ where: { id }, data });
      } else {
        await tx.gymClass.create({ data: { id: classId, companyId: ctx.companyId, ...data } });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'GYM_SETTINGS_CHANGED',
        entityType: 'gym_class',
        entityId: classId,
        newValues: data,
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.classList(tx, false);
    });
  }

  // --- Members -----------------------------------------------------------------------

  async members(ctx: AuthContext, q: string | undefined): Promise<MemberRow[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await this.gate(tx, ctx, 'members');
      const text = q?.trim() ?? '';
      const phone = text ? normalizePhone(text) : null;
      const rows = await tx.storeCustomer.findMany({
        where: {
          archivedAt: null,
          ...(text
            ? {
                OR: [
                  { name: { contains: text, mode: 'insensitive' } },
                  { phone: { contains: phone ?? text } },
                ],
              }
            : { gymMemberships: { some: {} } }),
        },
        orderBy: { name: 'asc' },
        take: 50,
        select: {
          id: true,
          name: true,
          phone: true,
          gymMemberships: { select: MEMBERSHIP_SELECT },
          gymLink: { select: { id: true } },
        },
      });
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        has_account: r.gymLink !== null,
        current: currentOf(r.gymMemberships, access.today),
      }));
    });
  }

  async memberPayload(tx: TenantClient, id: string, today: string): Promise<MemberPayload> {
    const row = await tx.storeCustomer.findFirst({
      where: { id, archivedAt: null },
      select: {
        id: true,
        name: true,
        phone: true,
        notes: true,
        gymLink: { select: { id: true } },
        gymMemberships: { select: MEMBERSHIP_SELECT, orderBy: { createdAt: 'desc' } },
        gymCheckins: {
          orderBy: { checkedInAt: 'desc' },
          take: 20,
          select: { checkedInAt: true, membership: { select: { planName: true } } },
        },
        gymBookings: {
          where: { onDate: { gte: asDate(today) }, status: { not: 'cancelled' } },
          orderBy: { onDate: 'asc' },
          take: 20,
          select: {
            id: true,
            onDate: true,
            status: true,
            gymClass: { select: { name: true, startsAt: true } },
          },
        },
      },
    });
    if (!row) throw notFound();
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      has_account: row.gymLink !== null,
      notes: row.notes,
      current: currentOf(row.gymMemberships, today),
      memberships: row.gymMemberships.map((m) => membershipPayload(m, today)),
      checkins: row.gymCheckins.map((c) => ({
        at: c.checkedInAt.toISOString(),
        plan_name: c.membership.planName,
      })),
      bookings: row.gymBookings.map((b) => ({
        id: b.id,
        class_name: b.gymClass.name,
        on_date: day(b.onDate),
        starts_at: b.gymClass.startsAt,
        status: b.status,
      })),
    };
  }

  member(ctx: AuthContext, id: string): Promise<MemberPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await this.gate(tx, ctx, 'members');
      return this.memberPayload(tx, id, access.today);
    });
  }

  /** A new member, or the one the company already knows by this phone. */
  async addMember(ctx: AuthContext, dto: MemberDto): Promise<MemberPayload> {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw fieldError({ phone: ['invalid'] });
    const run = (): Promise<MemberPayload> =>
      this.tenant(ctx, async (tx) => {
        const access = await this.gate(tx, ctx, 'members');
        let row = await tx.storeCustomer.findFirst({ where: { phone }, select: { id: true } });
        if (!row)
          row = await tx.storeCustomer.create({
            data: {
              id: generateId(),
              companyId: ctx.companyId,
              phone,
              name: dto.name,
              notes: dto.notes ?? null,
              createdBy: ctx.userId,
            },
            select: { id: true },
          });
        return this.memberPayload(tx, row.id, access.today);
      });
    try {
      return await run();
    } catch (error) {
      // Two desks adding the same phone at once.
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }

  // --- Selling a membership ----------------------------------------------------------

  async sell(ctx: AuthContext, dto: SellDto, origin: RequestOrigin): Promise<MemberPayload> {
    const run = (): Promise<MemberPayload> =>
      this.tenant(ctx, async (tx) => {
        const access = await this.gate(tx, ctx, 'sell');
        const seen = await tx.gymMembership.findFirst({
          where: { clientKey: dto.client_key },
          select: { customerId: true },
        });
        if (seen) return this.memberPayload(tx, seen.customerId, access.today);
        const member = await tx.storeCustomer.findFirst({
          where: { id: dto.customer_id, archivedAt: null },
          select: { id: true },
        });
        if (!member) throw fieldError({ customer_id: ['not_found'] });
        const plan = await tx.gymPlan.findFirst({ where: { id: dto.plan_id, active: true } });
        if (!plan) throw fieldError({ plan_id: ['not_found'] });
        const starts = dto.starts_on ?? access.today;
        // Back-dated a week at most (a late entry), and not more than two months ahead.
        if (starts < addDays(access.today, -7) || starts > addDays(access.today, 60))
          throw fieldError({ starts_on: ['invalid'] });
        const id = generateId();
        const ends = endsOn(starts, plan.days);
        await tx.gymMembership.create({
          data: {
            id,
            companyId: ctx.companyId,
            customerId: member.id,
            planId: plan.id,
            planName: plan.name,
            kind: plan.kind,
            startsOn: asDate(starts),
            endsOn: asDate(ends),
            visits: plan.visits,
            price: plan.price,
            paidBy: dto.paid_by,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'GYM_MEMBERSHIP_SOLD',
          entityType: 'gym_membership',
          entityId: id,
          newValues: {
            customer_id: member.id,
            plan: plan.name,
            starts_on: starts,
            ends_on: ends,
            visits: plan.visits,
            price: money(plan.price).toString(),
            paid_by: dto.paid_by,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.memberPayload(tx, member.id, access.today);
      });
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }

  cancel(
    ctx: AuthContext,
    id: string,
    dto: CancelMembershipDto,
    origin: RequestOrigin,
  ): Promise<MemberPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await this.gate(tx, ctx, 'setup');
      const m = await tx.gymMembership.findFirst({ where: { id } });
      if (!m) throw notFound();
      if (m.status === 'cancelled')
        throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
      await tx.gymMembership.update({
        where: { id },
        data: { status: 'cancelled', cancelReason: dto.reason, cancelledAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'GYM_MEMBERSHIP_CANCELLED',
        entityType: 'gym_membership',
        entityId: id,
        oldValues: { status: m.status },
        newValues: { status: 'cancelled', reason: dto.reason },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.memberPayload(tx, m.customerId, access.today);
    });
  }

  // --- The front desk: check-in ------------------------------------------------------

  /**
   * A check-in in this gym's tenant: the front desk's, or the door's scan of a
   * member's badge. `createdBy` is whoever did it (desk user or door user).
   */
  async checkinFor(
    tx: TenantClient,
    companyId: string,
    today: string,
    customerId: string,
    createdBy: string,
  ): Promise<CheckinPayload> {
    const member = await tx.storeCustomer.findFirst({
      where: { id: customerId, archivedAt: null },
      select: { id: true, name: true, phone: true },
    });
    if (!member) throw notFound();
    // One desk at a time per member: the visit count stays right.
    await tx.$executeRaw`SELECT 1 FROM gym_memberships WHERE customer_id = ${customerId}::uuid FOR UPDATE`;
    const rows = await tx.gymMembership.findMany({
      where: { customerId },
      select: MEMBERSHIP_SELECT,
    });
    // Already in today on a membership that still covers today: the same visit.
    const earlier = await tx.gymCheckin.findFirst({
      where: { customerId, onDate: asDate(today) },
      orderBy: { checkedInAt: 'asc' },
      select: { id: true, checkedInAt: true, membershipId: true },
    });
    if (earlier) {
      const m = rows.find((r) => r.id === earlier.membershipId);
      if (m)
        return {
          id: earlier.id,
          member,
          membership: membershipPayload(m, today),
          at: earlier.checkedInAt.toISOString(),
          again: true,
        };
    }
    const pick = pickForCheckin(
      rows.map((r) => ({ ...facts(r), row: r })),
      today,
    );
    if (!('use' in pick))
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 422, {
        fields: { membership: [pick.problem] },
      });
    const use = pick.use.row;
    const id = generateId();
    const at = new Date();
    await tx.gymCheckin.create({
      data: {
        id,
        companyId,
        customerId,
        membershipId: use.id,
        onDate: asDate(today),
        checkedInAt: at,
        createdBy,
      },
    });
    if (use.visits !== null)
      await tx.gymMembership.update({
        where: { id: use.id },
        data: { visitsUsed: { increment: 1 } },
      });
    const fresh = await tx.gymMembership.findUniqueOrThrow({
      where: { id: use.id },
      select: MEMBERSHIP_SELECT,
    });
    return {
      id,
      member,
      membership: membershipPayload(fresh, today),
      at: at.toISOString(),
      again: false,
    };
  }

  async checkin(ctx: AuthContext, customerId: string): Promise<CheckinPayload> {
    const run = (): Promise<CheckinPayload> =>
      this.tenant(ctx, async (tx) => {
        const access = await this.gate(tx, ctx, 'checkin');
        return this.checkinFor(tx, ctx.companyId, access.today, customerId, ctx.userId);
      });
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }

  checkinsToday(ctx: AuthContext): Promise<CheckinPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await this.gate(tx, ctx, 'checkin');
      const rows = await tx.gymCheckin.findMany({
        where: { onDate: asDate(access.today) },
        orderBy: { checkedInAt: 'desc' },
        take: 200,
        select: {
          id: true,
          checkedInAt: true,
          customer: { select: { id: true, name: true, phone: true } },
          membership: { select: MEMBERSHIP_SELECT },
        },
      });
      return rows.map((r) => ({
        id: r.id,
        member: r.customer,
        membership: membershipPayload(r.membership, access.today),
        at: r.checkedInAt.toISOString(),
        again: false,
      }));
    });
  }

  // --- Classes: the week, rosters and bookings ---------------------------------------

  async sessionsFrom(tx: TenantClient, from: string, days: number): Promise<SessionPayload[]> {
    const classes = await this.classList(tx, true);
    const list = sessions(
      classes.map((c) => ({ ...c, weekday: c.weekday, startsAt: c.starts_at })),
      from,
      days,
    );
    const counts = await tx.gymBooking.groupBy({
      by: ['classId', 'onDate'],
      where: {
        onDate: { gte: asDate(from), lte: asDate(addDays(from, days - 1)) },
        status: { not: 'cancelled' },
      },
      _count: { _all: true },
    });
    const booked = new Map(counts.map((c) => [`${c.classId}|${day(c.onDate)}`, c._count._all]));
    return list.map(({ date, cls }) => {
      const { startsAt: _s, ...payload } = cls;
      void _s;
      return { class: payload, on_date: date, booked: booked.get(`${cls.id}|${date}`) ?? 0 };
    });
  }

  timetable(ctx: AuthContext, from: string | undefined): Promise<SessionPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveGym(tx, ctx);
      if (!access.enabled) throw notFound();
      if (!access.actions.includes('book') && !access.actions.includes('roster'))
        throw new AppException(ERROR_CODES.FORBIDDEN, 403);
      return this.sessionsFrom(tx, from ?? this.todayOf(access), 7);
    });
  }

  async rosterOf(tx: TenantClient, classId: string, onDate: string): Promise<BookingPayload[]> {
    const rows = await tx.gymBooking.findMany({
      where: { classId, onDate: asDate(onDate) },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        status: true,
        customer: { select: { id: true, name: true, phone: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      member: r.customer,
      status: r.status as BookingPayload['status'],
    }));
  }

  roster(ctx: AuthContext, classId: string, onDate: string): Promise<BookingPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, 'roster');
      const cls = await tx.gymClass.findFirst({ where: { id: classId }, select: { id: true } });
      if (!cls) throw notFound();
      return this.rosterOf(tx, classId, onDate);
    });
  }

  /** A booking in this gym's tenant: by the front desk, or by the member from their own account. */
  async bookFor(
    tx: TenantClient,
    companyId: string,
    today: string,
    createdBy: string,
    dto: BookDto,
  ): Promise<BookingPayload[]> {
    // One booking at a time per class: the last place is given once.
    await tx.$executeRaw`SELECT 1 FROM gym_classes WHERE id = ${dto.class_id}::uuid FOR UPDATE`;
    const cls = await tx.gymClass.findFirst({ where: { id: dto.class_id, active: true } });
    if (!cls) throw fieldError({ class_id: ['not_found'] });
    const member = await tx.storeCustomer.findFirst({
      where: { id: dto.customer_id, archivedAt: null },
      select: { id: true },
    });
    if (!member) throw fieldError({ customer_id: ['not_found'] });
    const existing = await tx.gymBooking.findFirst({
      where: { classId: cls.id, onDate: asDate(dto.on_date), customerId: member.id },
    });
    if (existing && existing.status !== 'cancelled') return this.rosterOf(tx, cls.id, dto.on_date);
    const booked = await tx.gymBooking.count({
      where: { classId: cls.id, onDate: asDate(dto.on_date), status: { not: 'cancelled' } },
    });
    const memberships = await tx.gymMembership.findMany({
      where: { customerId: member.id },
      select: MEMBERSHIP_SELECT,
    });
    const covered = memberships.some((m) => standingOn(facts(m), dto.on_date) === 'active');
    const problem = bookingProblem({
      today,
      date: dto.on_date,
      weekday: cls.weekday,
      capacity: cls.capacity,
      booked,
      covered,
    });
    if (problem)
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 422, {
        fields: { booking: [problem] },
      });
    if (existing)
      await tx.gymBooking.update({
        where: { id: existing.id },
        data: { status: 'booked', createdBy },
      });
    else
      await tx.gymBooking.create({
        data: {
          id: generateId(),
          companyId,
          classId: cls.id,
          onDate: asDate(dto.on_date),
          customerId: member.id,
          createdBy,
        },
      });
    return this.rosterOf(tx, cls.id, dto.on_date);
  }

  async book(ctx: AuthContext, dto: BookDto): Promise<BookingPayload[]> {
    const run = (): Promise<BookingPayload[]> =>
      this.tenant(ctx, async (tx) => {
        const access = await this.gate(tx, ctx, 'book');
        return this.bookFor(tx, ctx.companyId, access.today, ctx.userId, dto);
      });
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }

  /** Cancel a place (front desk) or mark it attended (coach or desk). */
  bookingStep(
    ctx: AuthContext,
    id: string,
    step: 'cancel' | 'attend' | 'unattend',
  ): Promise<BookingPayload[]> {
    return this.tenant(ctx, async (tx) => {
      await this.gate(tx, ctx, step === 'cancel' ? 'book' : 'roster');
      const b = await tx.gymBooking.findFirst({ where: { id } });
      if (!b) throw notFound();
      const next = step === 'cancel' ? 'cancelled' : step === 'attend' ? 'attended' : 'booked';
      await tx.gymBooking.update({ where: { id }, data: { status: next } });
      return this.rosterOf(tx, b.classId, day(b.onDate));
    });
  }

  // --- The owner's day ---------------------------------------------------------------

  dashboard(ctx: AuthContext): Promise<DashboardPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await this.gate(tx, ctx, 'setup');
      const today = access.today;
      const startOfDay = new Date(Date.now() - 36 * 3_600_000);
      const [checkins, covering, sold, expiring] = await Promise.all([
        tx.gymCheckin.count({ where: { onDate: asDate(today) } }),
        tx.gymMembership.findMany({
          where: {
            status: 'active',
            startsOn: { lte: asDate(today) },
            endsOn: { gte: asDate(today) },
          },
          select: { customerId: true, visits: true, visitsUsed: true },
        }),
        tx.gymMembership.findMany({
          where: { createdAt: { gte: startOfDay } },
          select: { createdAt: true, price: true, paidBy: true },
        }),
        tx.gymMembership.findMany({
          where: {
            status: 'active',
            endsOn: { gte: asDate(today), lte: asDate(addDays(today, 7)) },
          },
          orderBy: { endsOn: 'asc' },
          take: 30,
          select: {
            ...MEMBERSHIP_SELECT,
            customer: { select: { id: true, name: true, phone: true } },
          },
        }),
      ]);
      const active = new Set(
        covering
          .filter((m) => m.visits === null || m.visitsUsed < m.visits)
          .map((m) => m.customerId),
      );
      const todays = sold.filter(
        (m) => formatCalendarDate(calendarDateIn(m.createdAt, access.timeZone)) === today,
      );
      const sum = (kind: string): string =>
        Decimal.sum(
          todays.filter((m) => m.paidBy === kind).map((m) => money(m.price)),
          2,
        ).toString();
      return {
        today,
        checkins_today: checkins,
        active_members: active.size,
        sales_today: { count: todays.length, cash: sum('cash'), card: sum('card') },
        expiring: expiring.map((m) => ({
          member: m.customer,
          plan_name: m.planName,
          ends_on: day(m.endsOn),
          visits_left: visitsLeft(facts(m)),
        })),
        classes_today: await this.sessionsFrom(tx, today, 1),
      };
    });
  }
}
