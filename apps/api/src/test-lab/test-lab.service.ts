/**
 * 1to1OS — the test lab.
 *
 * A lab is a group of companies, one for each kind of business (and one
 * Personal workspace), that the team uses to see the product exactly as
 * customers do. Only the platform owner (owner key) creates a lab or adds a
 * tester to one. Anyone signed in to a lab company may switch to any active
 * account of a company in the same lab — an owner, a cashier, a waiter — and
 * to nothing else: real companies belong to no lab.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId, listTestLabPeople, lookupUsersByEmail, withPlatformContext } from '@ufuq/db';
import type { PrismaClient, TestLabPersonRow } from '@ufuq/db';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PasswordService } from '../auth/password.service.js';
import { SessionService } from '../auth/session.service.js';
import type { ClientType, CreatedSession } from '../auth/session.service.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { BusinessActivity } from '../public-site/public.dto.js';

import type { AddTesterDto, CreateTestLabDto } from './test-lab.dto.js';

/** The businesses of a lab, in the order the switcher shows them, then Personal. */
export const LAB_ACTIVITIES = [
  'supermarket',
  'food',
  'medical',
  'retail',
  'clothing',
  'perfume',
  'fitness',
  'beauty',
  'other',
] as const satisfies readonly BusinessActivity[];

const LAB_NAMES: Readonly<Record<string, string>> = {
  supermarket: 'Test lab · Supermarket',
  food: 'Test lab · Restaurant',
  medical: 'Test lab · Clinic',
  retail: 'Test lab · Retail shop',
  clothing: 'Test lab · Clothing store',
  perfume: 'Test lab · Perfume store',
  fitness: 'Test lab · Gym',
  beauty: 'Test lab · Beauty salon',
  other: 'Test lab · Other business',
  personal: 'Test lab · Personal',
  cafe: 'Test lab · Cafe',
};

export interface LabCompany {
  readonly company_id: string;
  readonly activity: string;
  readonly email: string;
}

export interface LabPayload {
  readonly lab: boolean;
  readonly current_user_id: string;
  readonly companies: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly activity: string | null;
    readonly people: readonly {
      readonly user_id: string;
      readonly name: string;
      readonly email: string;
      readonly role_key: string;
      readonly staff_role: string | null;
    }[];
  }[];
}

/** `name+tag@domain`: the same inbox, a different account. */
export function aliasOf(email: string, tag: string): string {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at).split('+')[0] ?? '';
  return `${local}+${tag}@${email.slice(at + 1)}`;
}

function notFound(): AppException {
  return new AppException(ERROR_CODES.NOT_FOUND, 404);
}

@Injectable()
export class TestLabService {
  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  private policy(password: string): void {
    const violations = this.passwords.checkPolicy(password);
    if (violations.length)
      throw new AppException(ERROR_CODES.PASSWORD_POLICY_VIOLATION, 422, {
        fields: { password: violations.map((v) => v.code) },
      });
  }

  private async emailFree(email: string): Promise<boolean> {
    const found = await withPlatformContext(this.prisma, (tx) => lookupUsersByEmail(tx, email));
    return found.length === 0;
  }

  /**
   * The owner builds a lab for one tester: a company for each kind of
   * business and a Personal workspace, each with the tester as its owner.
   * The tester signs in with their own email (the supermarket) when it is
   * free, and every other company with `name+lab-<kind>@domain`.
   */
  async create(dto: CreateTestLabDto): Promise<{ group: string; companies: LabCompany[] }> {
    this.policy(dto.password);
    const passwordHash = await this.passwords.hash(dto.password);
    const group = generateId();
    const plan: { activity: string; email: string; cafe?: boolean }[] = [
      ...LAB_ACTIVITIES,
      'personal' as const,
    ].map((activity) => ({ activity, email: aliasOf(dto.email, `lab-${activity}`) }));
    // The cafe: a restaurant run counter first, beside the restaurant.
    plan.splice(2, 0, { activity: 'food', email: aliasOf(dto.email, 'lab-cafe'), cafe: true });
    // The tester's own email opens the supermarket, unless it is already in use.
    if (await this.emailFree(dto.email)) plan[0] = { activity: 'supermarket', email: dto.email };
    for (const p of plan) {
      if (!(await this.emailFree(p.email)))
        throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [p.email] } });
    }
    const out: LabCompany[] = [];
    for (const p of plan) {
      out.push(
        await this.makeCompany(group, p.activity, p.email, dto.name, passwordHash, p.cafe === true),
      );
    }
    return { group, companies: out };
  }

  /**
   * A lab built before the cafe existed gets one: its owner adds it from
   * inside the lab, signing in to it with the same password.
   */
  async addCafe(ctx: AuthContext): Promise<LabCompany> {
    const group = await this.labOf(ctx);
    if (!group) throw notFound();
    if (!['admin', 'super_admin'].includes(ctx.roleKey))
      throw new AppException(ERROR_CODES.FORBIDDEN, 403);
    const people = await this.people(group);
    const existing = people.find((p) => p.companyName === LAB_NAMES.cafe);
    if (existing)
      return { company_id: existing.companyId, activity: 'food', email: existing.email };
    const me = await this.audit.withTenant(ctx.companyId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { email: true, displayName: true, passwordHash: true },
      }),
    );
    if (!me.passwordHash) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
    const email = aliasOf(me.email, 'lab-cafe');
    if (!(await this.emailFree(email)))
      throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [email] } });
    return this.makeCompany(
      group,
      'food',
      email,
      me.displayName ?? 'Tester',
      me.passwordHash,
      true,
    );
  }

  private async makeCompany(
    group: string,
    activity: string,
    email: string,
    name: string,
    passwordHash: string,
    cafe: boolean,
  ): Promise<LabCompany> {
    const companyId = generateId();
    const userId = generateId();
    const personal = activity === 'personal';
    await this.audit.withTenant(companyId, async (tx) => {
      const role = await tx.role.findFirstOrThrow({
        where: { key: personal ? 'personal' : 'admin', companyId: null, isSystem: true },
      });
      await tx.company.create({
        data: {
          id: companyId,
          name: (cafe ? LAB_NAMES.cafe : LAB_NAMES[activity]) ?? 'Test lab',
          slug: `lab-${companyId}`,
          timezone: 'Africa/Cairo',
          defaultLocale: 'en',
          kind: personal ? 'personal' : 'business',
          businessActivity: personal ? null : activity,
          ...(activity === 'medical' ? { businessSubtype: 'clinic' } : {}),
          employeeCountRange: personal ? null : '11-50',
          status: 'active',
          testLabGroup: group,
        },
      });
      await tx.user.create({
        data: {
          id: userId,
          companyId,
          email,
          displayName: name,
          roleId: role.id,
          passwordHash,
          status: 'active',
          locale: 'en',
          emailVerifiedAt: new Date(),
        },
      });
      await tx.company.update({ where: { id: companyId }, data: { createdBy: userId } });
      if (cafe) {
        await tx.restaurantSettings.create({
          data: { companyId, counterFirst: true, pricesIncludeTax: true, tips: true },
        });
      }
      await this.audit.record(tx, {
        companyId,
        userId,
        action: 'TEST_LAB_CREATED',
        entityType: 'company',
        entityId: companyId,
        newValues: { group, activity, ...(cafe ? { cafe: true } : {}) },
      });
    });
    return { company_id: companyId, activity, email };
  }

  /** Another tester for an existing lab: an owner account of its supermarket. */
  async addTester(group: string, dto: AddTesterDto): Promise<LabCompany> {
    this.policy(dto.password);
    const people = await withPlatformContext(this.prisma, (tx) => listTestLabPeople(tx, group));
    const home =
      people.find((p) => p.businessActivity === 'supermarket') ??
      people.find((p) => p.companyKind === 'business');
    if (!home) throw notFound();
    if (!(await this.emailFree(dto.email)))
      throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [dto.email] } });
    const passwordHash = await this.passwords.hash(dto.password);
    const userId = generateId();
    await this.audit.withTenant(home.companyId, async (tx) => {
      const role = await tx.role.findFirstOrThrow({
        where: { key: 'admin', companyId: null, isSystem: true },
      });
      await tx.user.create({
        data: {
          id: userId,
          companyId: home.companyId,
          email: dto.email,
          displayName: dto.name,
          roleId: role.id,
          passwordHash,
          status: 'active',
          locale: 'en',
          emailVerifiedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        companyId: home.companyId,
        userId,
        action: 'TEST_LAB_CREATED',
        entityType: 'user',
        entityId: userId,
        newValues: { group, tester: dto.email },
      });
    });
    return { company_id: home.companyId, activity: home.businessActivity ?? '', email: dto.email };
  }

  /** The caller's lab, or null for a real company. */
  private async labOf(ctx: AuthContext): Promise<string | null> {
    const company = await this.audit.withTenant(ctx.companyId, (tx) =>
      tx.company.findUnique({ where: { id: ctx.companyId }, select: { testLabGroup: true } }),
    );
    return company?.testLabGroup ?? null;
  }

  private async people(group: string): Promise<readonly TestLabPersonRow[]> {
    return withPlatformContext(this.prisma, (tx) => listTestLabPeople(tx, group));
  }

  async show(ctx: AuthContext): Promise<LabPayload> {
    const group = await this.labOf(ctx);
    if (!group) return { lab: false, current_user_id: ctx.userId, companies: [] };
    const rows = await this.people(group);
    const companies = new Map<string, LabPayload['companies'][number]>();
    for (const r of rows) {
      const company = companies.get(r.companyId) ?? {
        id: r.companyId,
        name: r.companyName,
        kind: r.companyKind,
        activity: r.businessActivity,
        people: [],
      };
      companies.set(r.companyId, {
        ...company,
        people: [
          ...company.people,
          {
            user_id: r.userId,
            name: r.displayName,
            email: r.email,
            role_key: r.roleKey,
            staff_role: r.staffRole,
          },
        ],
      });
    }
    return { lab: true, current_user_id: ctx.userId, companies: [...companies.values()] };
  }

  /**
   * Become another account of the same lab: a new session for it, and the
   * caller's own session ended. Recorded in both companies.
   */
  async switchTo(
    ctx: AuthContext,
    userId: string,
    clientType: ClientType,
    origin: { ipAddress: string | null; userAgent: string | null },
  ): Promise<{ session: CreatedSession; roleKey: string; kind: string }> {
    const group = await this.labOf(ctx);
    if (!group) throw notFound();
    const target = (await this.people(group)).find((p) => p.userId === userId);
    if (!target) throw notFound();
    const session = await this.sessions.create({
      userId: target.userId,
      companyId: target.companyId,
      clientType,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
      rememberMe: true,
    });
    await this.audit.withTenant(target.companyId, (tx) =>
      this.audit.record(tx, {
        companyId: target.companyId,
        userId: target.userId,
        action: 'TEST_LAB_SWITCHED',
        entityType: 'user',
        entityId: target.userId,
        newValues: { from_user: ctx.userId, from_company: ctx.companyId },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      }),
    );
    if (target.companyId !== ctx.companyId || target.userId !== ctx.userId) {
      await this.audit.withTenant(ctx.companyId, (tx) =>
        this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'TEST_LAB_SWITCHED',
          entityType: 'user',
          entityId: ctx.userId,
          newValues: { to_user: target.userId, to_company: target.companyId },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        }),
      );
    }
    await this.sessions.revoke(ctx.companyId, ctx.sessionId);
    return { session, roleKey: target.roleKey, kind: target.companyKind };
  }
}
