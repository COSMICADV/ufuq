/**
 * Business — fitness centers (gyms), end to end: plans, members and their
 * memberships, the front desk's check-ins, and weekly classes with bookings.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - only a gym has /gym (others 404); the owner sets it up, the front desk
 *     sells and checks in, a coach sees rosters — each only what is theirs;
 *   - a membership copies its plan's dates, visits and price;
 *   - a check-in uses a period before a pack, one visit per day, and says why
 *     it cannot (expired, used up, none);
 *   - a class is booked only on its weekday, ahead, with a membership, up to
 *     its capacity;
 *   - another company sees none of it.
 */

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword, PERMISSIONS, ROLE_PERMISSIONS, SYSTEM_ROLES } from '@ufuq/auth';
import type { Env } from '@ufuq/config';
import { generateId, withPlatformContext, withTenant } from '@ufuq/db';
import type { PrismaClient } from '@ufuq/db';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { API_PREFIX } from '../src/api-prefix.js';
import { AppModule } from '../src/app.module.js';
import type { AppInfo } from '../src/app.tokens.js';
import { OBJECT_STORAGE } from '../src/attachments/object-storage.js';
import { PRISMA_CLIENT } from '../src/common/db.tokens.js';
import { ErrorFilter } from '../src/common/error.filter.js';
import { REDIS_CLIENT } from '../src/common/redis.tokens.js';
import { createValidationPipe } from '../src/common/validation-pipe.js';
import { MAIL_TRANSPORT } from '../src/mail/mail-transport.js';
import type { MailMessage, MailTransport } from '../src/mail/mail-transport.js';

import { allMigrationsSql } from './all-migrations.js';
import { FakeRedis } from './fake-redis.js';
import { InMemoryObjectStorage } from './in-memory-storage.js';

let pglite: PGlite;
let socket: PGLiteSocketServer;
let app: INestApplication;
let prisma: PrismaClient;

const redis = new FakeRedis();
const storage = new InMemoryObjectStorage();

class CapturingMail implements MailTransport {
  readonly sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}
const mail = new CapturingMail();

const CAFE = generateId();
const OTHER_CAFE = generateId();
const SHOP = generateId();

interface Account {
  readonly email: string;
  readonly password: string;
}

const OWNER = { email: 'owner@cafe.test', password: 'cafe-owner-password-2026' };
const OWNER_OTHER = { email: 'owner@other.test', password: 'other-owner-password-2026' };
const OWNER_SHOP = { email: 'owner@shop.test', password: 'shop-owner-password-2026' };
const DESK = { email: 'desk@gym.test', password: 'desk-password-2026' };
const COACH = { email: 'coach@gym.test', password: 'coach-password-2026' };

const APP_INFO: AppInfo = { name: 'ufuq-api-test', version: '0.0.0-test' };
const CAIRO = 'Africa/Cairo';

function testEnv(databaseUrl: string): Env {
  return {
    nodeEnv: 'test',
    databaseUrl,
    redisUrl: 'redis://unused.invalid:6379',
    storage: {
      endpoint: 'http://unused.invalid:9000',
      region: 'us-east-1',
      bucket: 'unused',
      accessKeyId: 'unused',
      secretAccessKey: 'unused',
      forcePathStyle: true,
      maxUploadBytes: 10 * 1024 * 1024,
    },
    mail: {
      smtpHost: 'unused.invalid',
      smtpPort: 1025,
      smtpSecure: false,
      smtpUser: null,
      smtpPassword: null,
      from: 'Ufuq <no-reply@ufuq.test>',
    },
    apiPort: 0,
    webPort: 0,
    webOrigin: 'http://localhost:3000',
  };
}

function week(): unknown[] {
  return Array.from({ length: 7 }, (_, day) => ({
    day_of_week: day,
    is_working_day: true,
    start_time: '09:00',
    end_time: '23:00',
  }));
}

function server(): Parameters<typeof request>[0] {
  return app.getHttpServer() as Parameters<typeof request>[0];
}

const tokens = new Map<string, string>();

function as(token: string) {
  const agent = request(server());
  const auth = <T extends { set: (key: string, value: string) => T }>(builder: T): T =>
    builder.set('Authorization', `Bearer ${token}`);
  return {
    get: (path: string) => auth(agent.get(`/${API_PREFIX}${path}`)),
    post: (path: string) => auth(agent.post(`/${API_PREFIX}${path}`)),
    patch: (path: string) => auth(agent.patch(`/${API_PREFIX}${path}`)),
    put: (path: string) => auth(agent.put(`/${API_PREFIX}${path}`)),
    delete: (path: string) => auth(agent.delete(`/${API_PREFIX}${path}`)),
  };
}

async function api(account: Account) {
  let token = tokens.get(account.email);
  if (token === undefined) {
    redis.reset();
    const response = await request(server())
      .post(`/${API_PREFIX}/auth/login`)
      .set('X-Client-Type', 'mobile')
      .send({ email: account.email, password: account.password });
    if (response.status !== 200)
      throw new Error(`Login failed for ${account.email}: ${JSON.stringify(response.body)}`);
    token = response.body.data.accessToken as string;
    tokens.set(account.email, token);
  }
  return as(token);
}

async function seedFixtures(): Promise<void> {
  const permissionIdByKey = new Map<string, string>();
  const roleIdByKey = new Map<string, string>();
  await withPlatformContext(prisma, async (tx) => {
    for (const permission of PERMISSIONS) {
      const row = await tx.permission.create({
        data: {
          id: generateId(),
          key: permission.key,
          module: permission.module,
          descriptionEn: permission.descriptionEn,
          descriptionAr: permission.descriptionAr,
        },
      });
      permissionIdByKey.set(permission.key, row.id);
    }
    for (const role of SYSTEM_ROLES) {
      const row = await tx.role.create({
        data: {
          id: generateId(),
          companyId: null,
          key: role.key,
          nameEn: role.nameEn,
          nameAr: role.nameAr,
          isSystem: true,
        },
      });
      roleIdByKey.set(role.key, row.id);
    }
    for (const grant of ROLE_PERMISSIONS) {
      await tx.rolePermission.create({
        data: {
          roleId: roleIdByKey.get(grant.role) as string,
          permissionId: permissionIdByKey.get(grant.permission) as string,
          scope: grant.scope,
        },
      });
    }
  });
  const adminRoleId = roleIdByKey.get('admin') as string;
  for (const [companyId, slug, admin, activity] of [
    [CAFE, 'gym', OWNER, 'fitness'],
    [OTHER_CAFE, 'other-gym', OWNER_OTHER, 'fitness'],
    [SHOP, 'shop', OWNER_SHOP, 'retail'],
  ] as const) {
    const passwordHash = await hashPassword(admin.password);
    await withTenant(prisma, companyId, async (tx) => {
      await tx.company.create({
        data: { id: companyId, name: slug, slug, timezone: CAIRO, businessActivity: activity },
      });
      await tx.user.create({
        data: {
          id: generateId(),
          companyId,
          email: admin.email,
          passwordHash,
          roleId: adminRoleId,
          status: 'active',
        },
      });
    });
  }
}

let scheduleId = '';
const staff = { desk: '', coach: '' };

async function hire(first: string, account: Account, code: string): Promise<string> {
  const response = await (await api(OWNER)).post('/employees').send({
    first_name: first,
    last_name: 'Cafe',
    email: account.email,
    employee_code: code,
    role_key: 'employee',
    work_schedule_id: scheduleId,
    monthly_salary: '8000.00',
    joining_date: '2026-01-05',
    send_invitation: false,
    password: account.password,
  });
  if (response.status !== 201)
    throw new Error(`Employee create failed: ${JSON.stringify(response.body)}`);
  return response.body.data.id as string;
}

beforeAll(async () => {
  pglite = new PGlite();
  await pglite.exec(allMigrationsSql());
  socket = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1' });
  let port = 0;
  socket.addEventListener('listening', (event) => {
    port = (event as Event & { detail: { port: number } }).detail.port;
  });
  await socket.start();
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register(
        testEnv(`postgresql://postgres@127.0.0.1:${String(port)}/postgres?connection_limit=1`),
        APP_INFO,
        { backgroundJobs: false },
      ),
    ],
  })
    .overrideProvider(REDIS_CLIENT)
    .useValue(redis)
    .overrideProvider(MAIL_TRANSPORT)
    .useValue(mail)
    .overrideProvider(OBJECT_STORAGE)
    .useValue(storage)
    .compile();
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalFilters(new ErrorFilter());
  app.useGlobalPipes(createValidationPipe());
  app.use(cookieParser());
  await app.listen(0, '127.0.0.1');
  prisma = app.get<PrismaClient>(PRISMA_CLIENT);
  await seedFixtures();
  await prisma.$executeRawUnsafe('SET ROLE ufuq_app');

  const owner = await api(OWNER);
  const schedule = await owner.post('/work-schedules').send({
    name: 'Cafe week',
    timezone: CAIRO,
    grace_period_minutes: 15,
    break_minutes: 30,
    half_day_threshold_hours: '4.00',
    overtime_policy: 'paid',
    is_default: true,
    days: week(),
  });
  scheduleId = schedule.body.data.id as string;
  staff.desk = await hire('Sara', DESK, 'D-1');
  staff.coach = await hire('Omar', COACH, 'K-1');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

let today = '';
let member = '';
let second = '';
const plan = { month: '', pack: '' };
let yoga = '';
const key = (): string => generateId().replace(/-/g, '');
const plusDays = (d: string, n: number): string =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();

describe('gym — access and setup', () => {
  it('only a gym has the gym; the owner sets up plans, classes and the team', async () => {
    const shop = await api(OWNER_SHOP);
    expect((await shop.get('/gym/me')).body.data.enabled).toBe(false);
    expect((await shop.get('/gym/plans')).status).toBe(404);

    const owner = await api(OWNER);
    const me = (await owner.get('/gym/me')).body.data;
    expect(me).toMatchObject({ enabled: true, owner: true });
    today = me.today as string;

    // Staff without a gym role see nothing.
    expect((await (await api(DESK)).get('/gym/members')).status).toBe(403);
    expect((await owner.put(`/gym/staff/${staff.desk}`).send({ role: 'reception' })).status).toBe(
      200,
    );
    const team = await owner.put(`/gym/staff/${staff.coach}`).send({ role: 'coach' });
    expect(
      (team.body.data as { employee_id: string; role: string | null }[]).filter((s) => s.role),
    ).toHaveLength(2);
    expect((await (await api(DESK)).get('/gym/me')).body.data).toMatchObject({
      role: 'reception',
      actions: ['members', 'sell', 'checkin', 'book', 'roster'],
    });

    const month = await owner
      .post('/gym/plans')
      .send({ name: '1 month', kind: 'period', days: 30, price: '900.00' });
    expect(month.status).toBe(201);
    const pack = await owner
      .post('/gym/plans')
      .send({ name: '2 visits', kind: 'visits', days: 60, visits: 2, price: '200.00' });
    const plans = pack.body.data as { id: string; name: string }[];
    plan.month = plans.find((p) => p.name === '1 month')!.id;
    plan.pack = plans.find((p) => p.name === '2 visits')!.id;
    const noVisits = await owner
      .post('/gym/plans')
      .send({ name: 'Bad', kind: 'visits', days: 30, price: '1.00' });
    expect(noVisits.status).toBe(422);
    // The desk does not set prices.
    expect(
      (
        await (await api(DESK))
          .post('/gym/plans')
          .send({ name: 'x', kind: 'period', days: 1, price: '1.00' })
      ).status,
    ).toBe(403);

    const tomorrow = plusDays(today, 1);
    const cls = await owner.post('/gym/classes').send({
      name: 'Yoga',
      coach_id: staff.coach,
      weekday: weekday(tomorrow),
      starts_at: '18:00',
      minutes: 60,
      capacity: 1,
    });
    expect(cls.status).toBe(201);
    yoga = (cls.body.data as { id: string }[])[0]!.id;
  });
});

describe('gym — members and the front desk', () => {
  it('adds members by phone, once', async () => {
    const desk = await api(DESK);
    const a = await desk.post('/gym/members').send({ name: 'Hana Adel', phone: '01012345678' });
    expect(a.status).toBe(201);
    member = a.body.data.id as string;
    expect(a.body.data.current).toBeNull();
    const again = await desk
      .post('/gym/members')
      .send({ name: 'Hana A.', phone: '+20 10 1234 5678' });
    expect(again.body.data.id).toBe(member);
    second = (await desk.post('/gym/members').send({ name: 'Karim Said', phone: '01198765432' }))
      .body.data.id as string;
    const found = await desk.get('/gym/members?q=hana');
    expect((found.body.data as { id: string }[]).map((m) => m.id)).toEqual([member]);
  });

  it('cannot check in without a membership; sells one with the plan’s dates and price', async () => {
    const desk = await api(DESK);
    const none = await desk.post('/gym/checkins').send({ customer_id: member });
    expect(none.status).toBe(422);
    expect(none.body.error.fields.membership).toEqual(['none']);

    const body = { client_key: key(), customer_id: member, plan_id: plan.month, paid_by: 'cash' };
    const sold = await desk.post('/gym/memberships').send(body);
    expect(sold.status).toBe(201);
    expect(sold.body.data.current).toMatchObject({
      plan_name: '1 month',
      kind: 'period',
      starts_on: today,
      ends_on: plusDays(today, 29),
      price: '900.00',
      paid_by: 'cash',
      standing: 'active',
    });
    // The same key is the same sale.
    const twice = await desk.post('/gym/memberships').send(body);
    expect(twice.body.data.memberships).toHaveLength(1);
    // A changed plan changes nothing already sold.
    await (await api(OWNER))
      .put(`/gym/plans/${plan.month}`)
      .send({ name: '1 month', kind: 'period', days: 30, price: '1000.00' });
    expect((await desk.get(`/gym/members/${member}`)).body.data.memberships[0].price).toBe(
      '900.00',
    );
  });

  it('checks in once a day; a pack uses a visit and runs out', async () => {
    const desk = await api(DESK);
    const first = await desk.post('/gym/checkins').send({ customer_id: member });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ again: false, membership: { kind: 'period' } });
    const again = await desk.post('/gym/checkins').send({ customer_id: member });
    expect(again.body.data).toMatchObject({ again: true, id: first.body.data.id });

    await desk
      .post('/gym/memberships')
      .send({ client_key: key(), customer_id: second, plan_id: plan.pack, paid_by: 'card' });
    const used = await desk.post('/gym/checkins').send({ customer_id: second });
    expect(used.body.data.membership).toMatchObject({ kind: 'visits', visits_left: 1 });
    // Make the visit tomorrow's (as if a day passed), then check in again.
    await withTenant(prisma, CAFE, (tx) =>
      tx.$executeRawUnsafe(
        `UPDATE gym_checkins SET on_date = on_date - 1 WHERE customer_id = '${second}'`,
      ),
    );
    const last = await desk.post('/gym/checkins').send({ customer_id: second });
    expect(last.body.data.membership.visits_left).toBe(0);
    await withTenant(prisma, CAFE, (tx) =>
      tx.$executeRawUnsafe(
        `UPDATE gym_checkins SET on_date = on_date - 2 WHERE customer_id = '${second}'`,
      ),
    );
    const out = await desk.post('/gym/checkins').send({ customer_id: second });
    expect(out.body.error.fields.membership).toEqual(['used_up']);

    const list = await desk.get('/gym/checkins/today');
    expect((list.body.data as { member: { id: string } }[]).map((c) => c.member.id)).toEqual([
      member,
    ]);
    // A coach does not run the desk.
    expect(
      (await (await api(COACH)).post('/gym/checkins').send({ customer_id: member })).status,
    ).toBe(403);
  });
});

describe('gym — classes', () => {
  it('books a class on its day, ahead, with a membership, up to its places', async () => {
    const desk = await api(DESK);
    const tomorrow = plusDays(today, 1);
    const week = await desk.get('/gym/timetable');
    expect(week.status).toBe(200);
    expect(week.body.data).toEqual([
      expect.objectContaining({
        on_date: tomorrow,
        booked: 0,
        class: expect.objectContaining({
          name: 'Yoga',
          coach: { id: staff.coach, name: 'Omar Cafe' },
        }),
      }),
    ]);
    const wrong = await desk
      .post('/gym/bookings')
      .send({ class_id: yoga, on_date: plusDays(today, 2), customer_id: member });
    expect(wrong.body.error.fields.booking).toEqual(['wrong_day']);
    const ok = await desk
      .post('/gym/bookings')
      .send({ class_id: yoga, on_date: tomorrow, customer_id: member });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toEqual([
      expect.objectContaining({
        status: 'booked',
        member: expect.objectContaining({ id: member }),
      }),
    ]);
    // The one place is taken.
    const full = await desk
      .post('/gym/bookings')
      .send({ class_id: yoga, on_date: tomorrow, customer_id: second });
    expect(full.body.error.fields.booking).toEqual(['no_membership']);
    await desk
      .post('/gym/memberships')
      .send({ client_key: key(), customer_id: second, plan_id: plan.month, paid_by: 'cash' });
    const fullNow = await desk
      .post('/gym/bookings')
      .send({ class_id: yoga, on_date: tomorrow, customer_id: second });
    expect(fullNow.body.error.fields.booking).toEqual(['full']);

    // The coach sees the roster and marks attendance; cancelling frees the place.
    const coach = await api(COACH);
    const roster = await coach.get(`/gym/classes/${yoga}/roster?on_date=${tomorrow}`);
    const booking = (roster.body.data as { id: string }[])[0]!.id;
    expect((await coach.patch(`/gym/bookings/${booking}/attend`)).body.data[0].status).toBe(
      'attended',
    );
    expect((await coach.patch(`/gym/bookings/${booking}/cancel`)).status).toBe(200);
    const freed = await desk
      .post('/gym/bookings')
      .send({ class_id: yoga, on_date: tomorrow, customer_id: second });
    expect(freed.status).toBe(201);
  });

  it('gives the owner the day; cancelling a membership needs the owner', async () => {
    const desk = await api(DESK);
    const owner = await api(OWNER);
    const day = (await owner.get('/gym/dashboard')).body.data;
    expect(day).toMatchObject({
      today,
      checkins_today: 1,
      active_members: 2,
      sales_today: { count: 3, cash: '1900.00', card: '200.00' },
    });
    const m = (await desk.get(`/gym/members/${member}`)).body.data.memberships[0].id as string;
    expect(
      (await desk.post(`/gym/memberships/${m}/cancel`).send({ reason: 'Moved away' })).status,
    ).toBe(403);
    const cancelled = await owner
      .post(`/gym/memberships/${m}/cancel`)
      .send({ reason: 'Moved away' });
    expect(cancelled.body.data.memberships[0]).toMatchObject({
      standing: 'cancelled',
      cancel_reason: 'Moved away',
    });
  });

  it('another company sees none of it', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get(`/gym/members/${member}`)).status).toBe(404);
    expect((await other.get('/gym/members?q=hana')).body.data).toEqual([]);
    expect((await other.post('/gym/checkins').send({ customer_id: member })).status).toBe(404);
  });
});

describe('gym — members with their own accounts, and the door', () => {
  let token = '';
  let spin = '';
  let code = '';
  const tomorrow = (): string => plusDays(today, 1);

  it('the front desk invites a member, who joins from their own login, once', async () => {
    const desk = await api(DESK);
    const owner = await api(OWNER);
    spin = (
      (
        await owner.post('/gym/classes').send({
          name: 'Spinning',
          weekday: weekday(tomorrow()),
          starts_at: '07:30',
          minutes: 45,
          capacity: 5,
        })
      ).body.data as { id: string; name: string }[]
    ).find((c) => c.name === 'Spinning')!.id;
    // Coaches do not invite.
    expect((await (await api(COACH)).post(`/gym/members/${member}/invite`)).status).toBe(403);
    const invite = await desk.post(`/gym/members/${member}/invite`);
    expect(invite.status).toBe(201);
    token = invite.body.data.token as string;
    expect(invite.body.data.path).toBe(`/join/gym/${token}`);

    // Any 1to1OS login can be a member's account: here, the shop owner's.
    const me = await api(OWNER_SHOP);
    const joined = await me.post('/member/gyms/join').send({ token });
    expect(joined.status).toBe(200);
    expect(joined.body.data).toMatchObject({ company_id: CAFE, name: 'gym' });
    expect((await me.post('/member/gyms/join').send({ token })).status).toBe(200);
    // The link is used: nobody else joins with it.
    const late = await (await api(OWNER_OTHER)).post('/member/gyms/join').send({ token });
    expect(late.body.error.fields.token).toEqual(['used']);
    expect(
      (await me.post('/member/gyms/join').send({ token: 'x'.repeat(32) })).body.error.fields.token,
    ).toEqual(['not_found']);
    const row = (await desk.get('/gym/members?q=hana')).body.data[0];
    expect(row.has_account).toBe(true);
  });

  it('the member sees their gym, and books and cancels a class themselves', async () => {
    const me = await api(OWNER_SHOP);
    const list = await me.get('/member/gyms');
    expect((list.body.data as { company_id: string }[]).map((g) => g.company_id)).toEqual([CAFE]);
    // Hana's month was cancelled by the owner: she has no membership to book with.
    const none = await me
      .post(`/member/gyms/${CAFE}/bookings`)
      .send({ class_id: spin, on_date: tomorrow() });
    expect(none.body.error.fields.booking).toEqual(['no_membership']);
    await (await api(DESK))
      .post('/gym/memberships')
      .send({ client_key: key(), customer_id: member, plan_id: plan.month, paid_by: 'card' });
    const booked = await me
      .post(`/member/gyms/${CAFE}/bookings`)
      .send({ class_id: spin, on_date: tomorrow() });
    expect(booked.status).toBe(201);
    const session = (
      booked.body.data.sessions as {
        class: { id: string };
        mine: { id: string } | null;
        booked: number;
      }[]
    ).find((s) => s.class.id === spin)!;
    expect(session).toMatchObject({ booked: 1, mine: { status: 'booked' } });
    expect(booked.body.data.current).toMatchObject({ plan_name: '1 month', standing: 'active' });
    const cancelled = await me.post(`/member/gyms/${CAFE}/bookings/${session.mine!.id}/cancel`);
    expect(
      (cancelled.body.data.sessions as { class: { id: string }; mine: unknown }[]).find(
        (s) => s.class.id === spin,
      )!.mine,
    ).toBeNull();
  });

  it('the door checks a member in from their code; a bad or foreign code is refused', async () => {
    const me = await api(OWNER_SHOP);
    const got = await me.get(`/member/gyms/${CAFE}/code`);
    expect(got.body.data).toMatchObject({ kind: 'member', name: 'Hana Adel' });
    code = got.body.data.code as string;
    expect(code).toMatch(/^7\d{20}$/);

    const desk = await api(DESK);
    const scan = await desk.post('/gym/door/scan').send({ code: `${code}\n` });
    expect(scan.status).toBe(200);
    expect(scan.body.data).toMatchObject({ kind: 'member', ok: true, name: 'Hana Adel' });
    expect((await desk.post('/gym/door/scan').send({ code: 'hello' })).body.data).toMatchObject({
      ok: false,
      problem: 'not_a_badge',
    });
    const forged = code.slice(0, -1) + String((Number(code.slice(-1)) + 1) % 10);
    expect((await desk.post('/gym/door/scan').send({ code: forged })).body.data.problem).toBe(
      'invalid',
    );
    // Another gym's door knows no such badge.
    expect(
      (await (await api(OWNER_OTHER)).post('/gym/door/scan').send({ code })).body.data.problem,
    ).toBe('invalid');
    // A coach does not run the door.
    expect((await (await api(COACH)).post('/gym/door/scan').send({ code })).status).toBe(403);
    // Another login is not this member.
    expect((await (await api(OWNER_OTHER)).get(`/member/gyms/${CAFE}`)).status).toBe(404);
    expect((await (await api(OWNER_OTHER)).get('/member/gyms')).body.data).toEqual([]);
  });

  it('a staff member’s code clocks them in, then out; the same scan twice changes nothing', async () => {
    const desk = await api(DESK);
    const owner = await api(OWNER);
    const mine = await desk.get('/gym/my-code');
    expect(mine.body.data).toMatchObject({ kind: 'staff', name: 'Sara Cafe' });
    const scanIn = await owner.post('/gym/door/scan').send({ code: mine.body.data.code });
    expect(scanIn.body.data).toMatchObject({ kind: 'staff', ok: true, step: 'in' });
    const again = await owner.post('/gym/door/scan').send({ code: mine.body.data.code });
    expect(again.body.data.step).toBe('again');
    expect((await desk.get('/attendance/today')).body.data).toBeTruthy();
    await withTenant(prisma, CAFE, (tx) =>
      tx.$executeRawUnsafe(
        `UPDATE gym_badges SET last_scan_at = now() - interval '5 minutes' WHERE kind = 'staff'`,
      ),
    );
    const out = await owner
      .post('/gym/door/scan')
      .send({ code: (await desk.get('/gym/my-code')).body.data.code });
    expect(out.body.data).toMatchObject({ kind: 'staff', ok: true, step: 'out' });
  });
});
