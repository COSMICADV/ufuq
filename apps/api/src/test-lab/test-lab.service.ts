/**
 * 1to1OS — the test lab.
 *
 * A lab is a group of companies, one for each kind of business (and one
 * Personal workspace), that the team uses to see the product exactly as
 * customers do. Only the platform owner (owner key) creates a lab or adds a
 * tester to one. Every company's owner account shares one email and
 * password, so one login opens the lab, and a kind of business added to the
 * platform later joins the lab when that login next opens the switcher. Anyone signed in to a lab company may switch to any active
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
import { BUSINESS_ACTIVITIES } from '../public-site/public.dto.js';

import type { AddTesterDto, CreateTestLabDto } from './test-lab.dto.js';

/** One kind of business a lab holds: a company of its own in every lab. */
export interface LabKind {
  /** Stored on the company (`test_lab_kind`); one company per kind per lab. */
  readonly key: string;
  /** The company's business activity; 'personal' for the Personal workspace. */
  readonly activity: string;
  readonly name: string;
  /** A restaurant run as a cafe (counter first, VAT in prices, tips). */
  readonly cafe?: boolean;
}

const NAMES: Readonly<Record<string, string>> = {
  supermarket: 'Test lab · Supermarket',
  food: 'Test lab · Restaurant',
  cafe: 'Test lab · Cafe',
  medical: 'Test lab · Clinic',
  retail: 'Test lab · Retail shop',
  clothing: 'Test lab · Clothing store',
  perfume: 'Test lab · Perfume store',
  fitness: 'Test lab · Gym',
  beauty: 'Test lab · Beauty salon',
  other: 'Test lab · Other business',
  personal: 'Test lab · Personal',
};

/** The switcher's order; an activity not listed here goes after these. */
const ORDER = [
  'supermarket',
  'food',
  'medical',
  'retail',
  'clothing',
  'perfume',
  'fitness',
  'beauty',
];

function nameOf(key: string): string {
  return NAMES[key] ?? `Test lab · ${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/**
 * Every kind of business a lab holds, built from the platform's own list of
 * business activities: an activity added there joins every lab by itself
 * (the next time the lab's owner opens the switcher). A variant of an
 * activity, such as the cafe, is listed here; the Personal workspace is last.
 */
export const LAB_KINDS: readonly LabKind[] = (() => {
  const rank = (a: string): number => {
    const i = ORDER.indexOf(a);
    return i === -1 ? ORDER.length + (a === 'other' ? 1 : 0) : i;
  };
  const activities = [...BUSINESS_ACTIVITIES].sort((a, b) => rank(a) - rank(b));
  const kinds: LabKind[] = [];
  for (const activity of activities) {
    kinds.push({ key: activity, activity, name: nameOf(activity) });
    if (activity === 'food')
      kinds.push({ key: 'cafe', activity, name: nameOf('cafe'), cafe: true });
  }
  kinds.push({ key: 'personal', activity: 'personal', name: nameOf('personal') });
  return kinds;
})();

export interface LabCompany {
  readonly company_id: string;
  readonly kind: string;
  readonly activity: string;
  readonly email: string;
}

export interface LabPayload {
  readonly lab: boolean;
  readonly current_user_id: string;
  /** The lab's one login: the email of the caller's owner account, if it is one. */
  readonly login_email: string | null;
  /** Companies added to the lab by this request (new kinds of business). */
  readonly added: readonly string[];
  readonly companies: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly lab_kind: string | null;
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

/** Prisma's unique-constraint failure (P2002), whatever wraps it. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'P2002'
  );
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

  /** Some account with this email belongs to a lab company. */
  private async inLab(email: string): Promise<boolean> {
    const found = await withPlatformContext(this.prisma, (tx) => lookupUsersByEmail(tx, email));
    for (const account of found) {
      const company = await this.audit.withTenant(account.companyId, (tx) =>
        tx.company.findUnique({
          where: { id: account.companyId },
          select: { testLabGroup: true },
        }),
      );
      if (company?.testLabGroup) return true;
    }
    return false;
  }

  /**
   * The owner builds a lab for one tester: a company for each kind of
   * business and a Personal workspace, each with the tester as its owner.
   * Every one of those owner accounts has the same email and password (an
   * email is unique per company), so the tester signs in once and switches.
   * The email is the tester's own when no account uses it, otherwise
   * `name+lab@domain`, so a real account never shares a password check
   * with the lab.
   */
  async create(dto: CreateTestLabDto): Promise<{ group: string; companies: LabCompany[] }> {
    this.policy(dto.password);
    // The same tester's lab exists already: their email opens it.
    if (await this.inLab(dto.email))
      throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [dto.email] } });
    const email = (await this.emailFree(dto.email)) ? dto.email : aliasOf(dto.email, 'lab');
    if (!(await this.emailFree(email)))
      throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [email] } });
    const passwordHash = await this.passwords.hash(dto.password);
    const group = generateId();
    const out: LabCompany[] = [];
    for (const kind of LAB_KINDS) {
      out.push(await this.makeCompany(group, kind, email, dto.name, passwordHash));
    }
    return { group, companies: out };
  }

  /**
   * The caller's own owner account in the lab, with what a new company of
   * the lab copies from it; null for anyone else (a cashier, a tester).
   */
  private async ownerLogin(
    ctx: AuthContext,
    rows: readonly TestLabPersonRow[],
  ): Promise<{ email: string; displayName: string; passwordHash: string } | null> {
    const me = rows.find((r) => r.userId === ctx.userId);
    if (!me?.companyOwner) return null;
    const user = await this.audit.withTenant(ctx.companyId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { email: true, displayName: true, passwordHash: true },
      }),
    );
    if (!user.passwordHash) return null;
    return {
      email: user.email,
      displayName: user.displayName ?? 'Tester',
      passwordHash: user.passwordHash,
    };
  }

  /**
   * Add every kind of business the lab does not have yet, owned by the
   * caller's login. Two requests at once cannot add a kind twice: the
   * second meets the one-company-per-kind index and is skipped.
   */
  private async fill(
    group: string,
    rows: readonly TestLabPersonRow[],
    login: { email: string; displayName: string; passwordHash: string },
  ): Promise<string[]> {
    const have = new Set(rows.map((r) => r.labKind).filter((k): k is string => k !== null));
    const added: string[] = [];
    for (const kind of LAB_KINDS) {
      if (have.has(kind.key)) continue;
      try {
        await this.makeCompany(group, kind, login.email, login.displayName, login.passwordHash);
        added.push(kind.key);
      } catch (error) {
        if (isUniqueViolation(error)) continue;
        throw error;
      }
    }
    return added;
  }

  /**
   * Give every company's owner account in the lab the caller's email and
   * password, so one login opens the whole lab. Staff and other testers
   * keep their own. A company where someone else already uses that email
   * is left as it is and reported.
   */
  async oneLogin(
    ctx: AuthContext,
    rename?: string,
  ): Promise<{ email: string; moved: number; skipped: string[] }> {
    const group = await this.labOf(ctx);
    if (!group) throw notFound();
    const rows = await this.people(group);
    const owned = await this.ownerLogin(ctx, rows);
    if (!owned) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
    // A new name for the lab's one login (its "master key"): every owner account,
    // the caller's too, takes it. Nobody outside this lab may already use it.
    const target = rename && rename !== owned.email ? rename : null;
    if (target) {
      const users = await withPlatformContext(this.prisma, (tx) => lookupUsersByEmail(tx, target));
      const ours = new Set(rows.map((r) => r.userId));
      if (users.some((u) => !ours.has(u.id)))
        throw new AppException(ERROR_CODES.CONFLICT, 409, { fields: { email: [target] } });
    }
    const login = { ...owned, email: target ?? owned.email };
    let moved = 0;
    const skipped: string[] = [];
    for (const owner of rows.filter((r) => r.companyOwner && (target || r.userId !== ctx.userId))) {
      const done = await this.audit.withTenant(owner.companyId, async (tx) => {
        const user = await tx.user.findUniqueOrThrow({
          where: { id: owner.userId },
          select: { email: true, passwordHash: true },
        });
        if (user.email === login.email && user.passwordHash === login.passwordHash) return 'same';
        const clash = await tx.user.findFirst({
          where: { companyId: owner.companyId, email: login.email, id: { not: owner.userId } },
          select: { id: true },
        });
        if (clash) return 'clash';
        await tx.user.update({
          where: { id: owner.userId },
          data: { email: login.email, passwordHash: login.passwordHash },
        });
        await this.audit.record(tx, {
          companyId: owner.companyId,
          userId: owner.userId,
          action: 'TEST_LAB_CREATED',
          entityType: 'user',
          entityId: owner.userId,
          oldValues: { email: user.email },
          newValues: { group, one_login: login.email, by: ctx.userId },
        });
        return 'moved';
      });
      if (done === 'moved') moved += 1;
      if (done === 'clash') skipped.push(owner.companyName);
    }
    return { email: login.email, moved, skipped };
  }

  private async makeCompany(
    group: string,
    kind: LabKind,
    email: string,
    name: string,
    passwordHash: string,
  ): Promise<LabCompany> {
    const { activity } = kind;
    const cafe = kind.cafe === true;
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
          name: kind.name,
          slug: `lab-${companyId}`,
          timezone: 'Africa/Cairo',
          defaultLocale: 'en',
          kind: personal ? 'personal' : 'business',
          businessActivity: personal ? null : activity,
          ...(activity === 'medical' ? { businessSubtype: 'clinic' } : {}),
          employeeCountRange: personal ? null : '11-50',
          status: 'active',
          testLabGroup: group,
          testLabKind: kind.key,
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
        newValues: { group, kind: kind.key, activity },
      });
    });
    return { company_id: companyId, kind: kind.key, activity, email };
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
    return {
      company_id: home.companyId,
      kind: home.labKind ?? '',
      activity: home.businessActivity ?? '',
      email: dto.email,
    };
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

  /**
   * The switcher's list. When the lab's own login opens it, any kind of
   * business the lab does not have yet is added first.
   */
  async show(ctx: AuthContext): Promise<LabPayload> {
    const group = await this.labOf(ctx);
    if (!group)
      return {
        lab: false,
        current_user_id: ctx.userId,
        login_email: null,
        added: [],
        companies: [],
      };
    let rows = await this.people(group);
    const login = await this.ownerLogin(ctx, rows);
    const added = login ? await this.fill(group, rows, login) : [];
    if (added.length) rows = await this.people(group);
    const companies = new Map<string, LabPayload['companies'][number]>();
    for (const r of rows) {
      const company = companies.get(r.companyId) ?? {
        id: r.companyId,
        name: r.companyName,
        kind: r.companyKind,
        lab_kind: r.labKind,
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
    return {
      lab: true,
      current_user_id: ctx.userId,
      login_email: login?.email ?? null,
      added,
      companies: [...companies.values()],
    };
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
