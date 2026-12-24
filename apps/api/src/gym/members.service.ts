/**
 * 1to1OS Business — gyms, phase 2: members with their own accounts, and the
 * door that scans members and staff.
 *
 *   - The front desk invites a member: a link with a one-use token (kept as
 *     its SHA-256, seven days). The member opens it signed in to any 1to1OS
 *     login — usually a free Personal account — and is linked.
 *   - From their own account a member sees each gym they belong to: their
 *     door code, membership and visits left, visits, and the week's classes,
 *     which they book and cancel themselves. Those reads and writes run in the
 *     gym's tenant, found through gym_links_for_user.
 *   - The door is a screen signed in as the front desk (or the owner). A
 *     member's code checks them in; a staff member's code clocks them in, or
 *     out if they are in, in the company's own attendance.
 */
import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { generateId, lookupGymInvite, lookupGymLinks, withPlatformContext } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { AttendanceService } from '../attendance/attendance.service.js';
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

import { badgeCode, codeProblem, parseCode, secondsLeft } from './badge-rules.js';
import { requireGym, resolveGym } from './gym-access.js';
import { addDays } from './gym-rules.js';
import { GymService } from './gym.service.js';
import type {
  BookingPayload,
  CheckinPayload,
  MemberPayload,
  SessionPayload,
} from './gym.service.js';

const INVITE_DAYS = 7;
/** A badge read twice within this many seconds is the same scan (a double read, or a door that bounced). */
const SAME_SCAN_SECONDS = 60;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface InvitePayload {
  /** The link's path; the web adds its origin and language. */
  readonly path: string;
  readonly token: string;
  readonly expires_at: string;
  readonly member: { readonly id: string; readonly name: string; readonly phone: string };
}

export interface MyGymRow {
  readonly company_id: string;
  readonly name: string;
  readonly currency: string;
  readonly current: MemberPayload['current'];
}

export interface MyGymPayload extends MyGymRow {
  readonly time_zone: string;
  readonly today: string;
  readonly member: MemberPayload;
  /** The next 7 days of classes, with this member's place in each. */
  readonly sessions: readonly (SessionPayload & {
    readonly mine: { readonly id: string; readonly status: string } | null;
  })[];
}

export interface CodePayload {
  readonly code: string;
  readonly seconds_left: number;
  readonly name: string;
  readonly kind: 'member' | 'staff';
}

export type DoorResult =
  | {
      readonly kind: 'member';
      readonly ok: true;
      readonly name: string;
      readonly checkin: CheckinPayload;
    }
  | {
      readonly kind: 'member';
      readonly ok: false;
      readonly name: string;
      readonly problem: string;
    }
  | {
      readonly kind: 'staff';
      readonly ok: boolean;
      readonly name: string;
      /** in = clocked in now, out = clocked out now, again = the same scan, done = already in and out today. */
      readonly step: 'in' | 'out' | 'again' | 'done';
      readonly problem?: string;
    }
  | {
      readonly kind: 'unknown';
      readonly ok: false;
      readonly problem: 'not_a_badge' | 'expired' | 'invalid';
    };

@Injectable()
export class GymMembersService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(GymService) private readonly gym: GymService,
    @Inject(ModuleRef) private readonly modules: ModuleRef,
  ) {
    super(prisma, audit);
  }

  /** The company's next free badge number, and the badge itself. */
  private async badgeFor(
    tx: TenantClient,
    companyId: string,
    owner: { kind: 'member'; customerId: string } | { kind: 'staff'; employeeId: string },
  ): Promise<{ id: string; number: number; secret: string }> {
    const where =
      owner.kind === 'member' ? { customerId: owner.customerId } : { employeeId: owner.employeeId };
    const found = await tx.gymBadge.findFirst({
      where,
      select: { id: true, number: true, secret: true },
    });
    if (found) return found;
    const last = await tx.gymBadge.aggregate({ _max: { number: true } });
    const badge = {
      id: generateId(),
      number: (last._max.number ?? 0) + 1,
      secret: randomBytes(32).toString('hex'),
    };
    await tx.gymBadge.create({
      data: {
        ...badge,
        companyId,
        kind: owner.kind,
        ...(owner.kind === 'member'
          ? { customerId: owner.customerId }
          : { employeeId: owner.employeeId }),
      },
    });
    return badge;
  }

  // --- The front desk invites a member -----------------------------------------------

  invite(ctx: AuthContext, customerId: string, origin: RequestOrigin): Promise<InvitePayload> {
    return this.tenant(ctx, async (tx) => {
      // Inviting is the front desk's job, as signing members up is.
      requireGym(await resolveGym(tx, ctx), 'sell');
      const member = await tx.storeCustomer.findFirst({
        where: { id: customerId, archivedAt: null },
        select: { id: true, name: true, phone: true },
      });
      if (!member) throw notFound();
      const token = randomBytes(24).toString('base64url');
      const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000);
      const id = generateId();
      await tx.gymMemberInvite.create({
        data: {
          id,
          companyId: ctx.companyId,
          customerId,
          tokenHash: sha256(token),
          expiresAt: expires,
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'GYM_MEMBER_INVITED',
        entityType: 'gym_member_invite',
        entityId: id,
        newValues: { customer_id: customerId, expires_at: expires.toISOString() },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return { path: `/join/gym/${token}`, token, expires_at: expires.toISOString(), member };
    });
  }

  // --- A member joins from their own account -----------------------------------------

  async join(ctx: AuthContext, token: string, origin: RequestOrigin): Promise<MyGymRow> {
    const hash = sha256(token);
    const found = await withPlatformContext(this.prisma, (tx) => lookupGymInvite(tx, hash));
    if (!found) throw fieldError({ token: ['not_found'] });
    try {
      return await this.audit.withTenant(found.companyId, async (tx) => {
        const invite = await tx.gymMemberInvite.findUniqueOrThrow({ where: { tokenHash: hash } });
        const mine = await tx.gymMemberLink.findFirst({
          where: { userId: ctx.userId },
          select: { customerId: true },
        });
        // Opening the link again once joined is fine; joining as someone else is not.
        if (mine && mine.customerId === invite.customerId)
          return this.row(tx, found.companyId, invite.customerId);
        if (invite.usedAt) throw fieldError({ token: ['used'] });
        if (invite.expiresAt.getTime() < Date.now()) throw fieldError({ token: ['expired'] });
        if (mine) throw fieldError({ token: ['already_member'] });
        const taken = await tx.gymMemberLink.findUnique({
          where: { customerId: invite.customerId },
        });
        if (taken) throw fieldError({ token: ['already_linked'] });
        const linkId = generateId();
        await tx.gymMemberLink.create({
          data: {
            id: linkId,
            companyId: found.companyId,
            customerId: invite.customerId,
            userId: ctx.userId,
          },
        });
        await tx.gymMemberInvite.update({ where: { id: invite.id }, data: { usedAt: new Date() } });
        await this.badgeFor(tx, found.companyId, { kind: 'member', customerId: invite.customerId });
        await this.audit.record(tx, {
          companyId: found.companyId,
          userId: ctx.userId,
          action: 'GYM_MEMBER_LINKED',
          entityType: 'gym_member_link',
          entityId: linkId,
          newValues: { customer_id: invite.customerId, invite_id: invite.id },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.row(tx, found.companyId, invite.customerId);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ token: ['already_linked'] });
      throw error;
    }
  }

  private async gymFacts(
    tx: TenantClient,
    companyId: string,
  ): Promise<{ name: string; currency: string; timeZone: string; today: string }> {
    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true, currency: true, timezone: true },
    });
    return {
      name: company.name,
      currency: company.currency,
      timeZone: company.timezone,
      today: formatCalendarDate(calendarDateIn(new Date(), company.timezone)),
    };
  }

  private async row(tx: TenantClient, companyId: string, customerId: string): Promise<MyGymRow> {
    const facts = await this.gymFacts(tx, companyId);
    const member = await this.gym.memberPayload(tx, customerId, facts.today);
    return {
      company_id: companyId,
      name: facts.name,
      currency: facts.currency,
      current: member.current,
    };
  }

  /** Runs `fn` in a gym the caller is a member of, with their member record. */
  private async asMember<T>(
    ctx: AuthContext,
    companyId: string,
    fn: (tx: TenantClient, customerId: string) => Promise<T>,
  ): Promise<T> {
    const links = await withPlatformContext(this.prisma, (tx) => lookupGymLinks(tx, ctx.userId));
    const link = links.find((l) => l.companyId === companyId);
    if (!link) throw notFound();
    return this.audit.withTenant(companyId, (tx) => fn(tx, link.customerId));
  }

  async myGyms(ctx: AuthContext): Promise<MyGymRow[]> {
    const links = await withPlatformContext(this.prisma, (tx) => lookupGymLinks(tx, ctx.userId));
    const out: MyGymRow[] = [];
    for (const link of links)
      out.push(
        await this.audit.withTenant(link.companyId, (tx) =>
          this.row(tx, link.companyId, link.customerId),
        ),
      );
    return out;
  }

  myGym(ctx: AuthContext, companyId: string): Promise<MyGymPayload> {
    return this.asMember(ctx, companyId, async (tx, customerId) => {
      const facts = await this.gymFacts(tx, companyId);
      const member = await this.gym.memberPayload(tx, customerId, facts.today);
      const sessions = await this.gym.sessionsFrom(tx, facts.today, 7);
      const mine = await tx.gymBooking.findMany({
        where: {
          customerId,
          onDate: {
            gte: new Date(`${facts.today}T00:00:00Z`),
            lte: new Date(`${addDays(facts.today, 6)}T00:00:00Z`),
          },
        },
        select: { id: true, classId: true, onDate: true, status: true },
      });
      const byKey = new Map(
        mine.map((b) => [`${b.classId}|${b.onDate.toISOString().slice(0, 10)}`, b]),
      );
      return {
        company_id: companyId,
        name: facts.name,
        currency: facts.currency,
        time_zone: facts.timeZone,
        today: facts.today,
        current: member.current,
        member,
        sessions: sessions.map((s) => {
          const b = byKey.get(`${s.class.id}|${s.on_date}`);
          return {
            ...s,
            mine: b && b.status !== 'cancelled' ? { id: b.id, status: b.status } : null,
          };
        }),
      };
    });
  }

  myCode(ctx: AuthContext, companyId: string): Promise<CodePayload> {
    return this.asMember(ctx, companyId, async (tx, customerId) => {
      const badge = await this.badgeFor(tx, companyId, { kind: 'member', customerId });
      const member = await tx.storeCustomer.findUniqueOrThrow({
        where: { id: customerId },
        select: { name: true },
      });
      const now = Date.now();
      return {
        code: badgeCode(badge.number, badge.secret, now),
        seconds_left: secondsLeft(now),
        name: member.name,
        kind: 'member',
      };
    });
  }

  myBook(
    ctx: AuthContext,
    companyId: string,
    dto: { class_id: string; on_date: string },
  ): Promise<MyGymPayload> {
    return this.asMember(ctx, companyId, async (tx, customerId) => {
      const facts = await this.gymFacts(tx, companyId);
      await this.gym.bookFor(tx, companyId, facts.today, ctx.userId, {
        ...dto,
        customer_id: customerId,
      });
      return null;
    }).then(() => this.myGym(ctx, companyId));
  }

  myCancel(ctx: AuthContext, companyId: string, bookingId: string): Promise<MyGymPayload> {
    return this.asMember(ctx, companyId, async (tx, customerId) => {
      const facts = await this.gymFacts(tx, companyId);
      const booking = await tx.gymBooking.findFirst({ where: { id: bookingId, customerId } });
      if (!booking) throw notFound();
      // A class that has passed stays as it was.
      if (booking.onDate.toISOString().slice(0, 10) < facts.today)
        throw fieldError({ booking: ['past'] });
      if (booking.status === 'booked')
        await tx.gymBooking.update({ where: { id: bookingId }, data: { status: 'cancelled' } });
      return null;
    }).then(() => this.myGym(ctx, companyId));
  }

  // --- Staff badge -------------------------------------------------------------------

  /** A gym staff member's (or the owner's) own code, for clocking in at the door. */
  staffCode(ctx: AuthContext): Promise<CodePayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveGym(tx, ctx);
      if (!access.enabled) throw notFound();
      if (!access.owner && !access.role) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
      if (!ctx.callerEmployeeId) throw fieldError({ employee: ['not_found'] });
      const employee = await tx.employee.findUniqueOrThrow({
        where: { id: ctx.callerEmployeeId },
        select: { firstName: true, lastName: true },
      });
      const badge = await this.badgeFor(tx, ctx.companyId, {
        kind: 'staff',
        employeeId: ctx.callerEmployeeId,
      });
      const now = Date.now();
      return {
        code: badgeCode(badge.number, badge.secret, now),
        seconds_left: secondsLeft(now),
        name: `${employee.firstName} ${employee.lastName}`.trim(),
        kind: 'staff',
      };
    });
  }

  // --- The door ----------------------------------------------------------------------

  async scan(ctx: AuthContext, text: string, origin: RequestOrigin): Promise<DoorResult> {
    const parsed = parseCode(text);
    if (!parsed) return { kind: 'unknown', ok: false, problem: 'not_a_badge' };
    const now = Date.now();
    const found = await this.tenant(ctx, async (tx) => {
      requireGym(await resolveGym(tx, ctx), 'checkin');
      const badge = await tx.gymBadge.findFirst({
        where: { number: parsed.number },
        select: {
          id: true,
          kind: true,
          secret: true,
          customerId: true,
          employeeId: true,
          lastScanAt: true,
        },
      });
      if (!badge) return { problem: 'invalid' as const };
      const problem = codeProblem(parsed, badge.secret, now);
      if (problem) return { problem };
      const again =
        badge.lastScanAt !== null && now - badge.lastScanAt.getTime() < SAME_SCAN_SECONDS * 1000;
      await tx.gymBadge.update({ where: { id: badge.id }, data: { lastScanAt: new Date(now) } });
      return { badge, again };
    });
    if ('problem' in found) return { kind: 'unknown', ok: false, problem: found.problem };
    const { badge, again } = found;

    if (badge.kind === 'member' && badge.customerId) {
      const customerId = badge.customerId;
      try {
        const checkin = await this.tenant(ctx, async (tx) => {
          const access = await resolveGym(tx, ctx);
          const today = formatCalendarDate(calendarDateIn(new Date(now), access.timeZone));
          return this.gym.checkinFor(tx, ctx.companyId, today, customerId, ctx.userId);
        });
        return { kind: 'member', ok: true, name: checkin.member.name, checkin };
      } catch (error) {
        if (error instanceof AppException && error.getStatus() === 422) {
          const name = await this.tenant(ctx, (tx) =>
            tx.storeCustomer.findUniqueOrThrow({
              where: { id: customerId },
              select: { name: true },
            }),
          );
          const fields = error.fields;
          return {
            kind: 'member',
            ok: false,
            name: name.name,
            problem: fields?.membership?.[0] ?? 'none',
          };
        }
        throw error;
      }
    }

    // Staff: in if not in yet, out if in; the same scan twice changes nothing.
    const employeeId = badge.employeeId ?? '';
    const employee = await this.tenant(ctx, (tx) =>
      tx.employee.findUniqueOrThrow({
        where: { id: employeeId },
        select: { firstName: true, lastName: true, status: true },
      }),
    );
    const name = `${employee.firstName} ${employee.lastName}`.trim();
    if (again) return { kind: 'staff', ok: true, name, step: 'again' };
    const attendance = this.modules.get(AttendanceService, { strict: false });
    // Their own record, written as the door's user: the audit shows who scanned.
    const as: AuthContext = { ...ctx, callerEmployeeId: employeeId };
    try {
      await attendance.checkIn(as, { work_mode: 'office', confirm_non_working_day: true }, origin);
      return { kind: 'staff', ok: true, name, step: 'in' };
    } catch (error) {
      if (!(error instanceof AppException)) throw error;
      if (error.appErrorCode !== ERROR_CODES.ALREADY_CHECKED_IN)
        return {
          kind: 'staff',
          ok: false,
          name,
          step: 'done',
          problem: String(error.appErrorCode),
        };
    }
    try {
      await attendance.checkOut(as, origin);
      return { kind: 'staff', ok: true, name, step: 'out' };
    } catch (error) {
      if (error instanceof AppException && error.appErrorCode === ERROR_CODES.ALREADY_CHECKED_OUT)
        return { kind: 'staff', ok: true, name, step: 'done' };
      if (error instanceof AppException)
        return {
          kind: 'staff',
          ok: false,
          name,
          step: 'done',
          problem: String(error.appErrorCode),
        };
      throw error;
    }
  }

  /** The front desk: who is linked to an account, for the member card. */
  async hasAccount(tx: TenantClient, customerIds: readonly string[]): Promise<Set<string>> {
    if (customerIds.length === 0) return new Set();
    const rows = await tx.gymMemberLink.findMany({
      where: { customerId: { in: [...customerIds] } },
      select: { customerId: true },
    });
    return new Set(rows.map((r) => r.customerId));
  }
}

export type { BookingPayload };
