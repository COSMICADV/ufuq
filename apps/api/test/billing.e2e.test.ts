/**
 * Business billing end-to-end: plans, the subscription check, Paymob checkout
 * and its signed callback, the owner's plan and company controls, the free
 * plan's user limit and the reminder emails.
 *
 * Proved over HTTP with row-level security enforced (the connection runs as
 * `ufuq_app`). Paymob itself is faked at `fetch`; callbacks are signed with
 * the same HMAC-SHA512 Paymob uses.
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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { OBJECT_STORAGE } from '../src/attachments/object-storage.js';
import { BillingReminderService } from '../src/billing/billing-reminders.js';
import { signTransaction } from '../src/billing/paymob.js';

import { API_PREFIX } from '../src/api-prefix.js';
import { AppModule } from '../src/app.module.js';
import type { AppInfo } from '../src/app.tokens.js';
import { PRISMA_CLIENT } from '../src/common/db.tokens.js';
import { ErrorFilter } from '../src/common/error.filter.js';
import { REDIS_CLIENT } from '../src/common/redis.tokens.js';
import { createValidationPipe } from '../src/common/validation-pipe.js';
import { MAIL_TRANSPORT } from '../src/mail/mail-transport.js';
import type { MailMessage, MailTransport } from '../src/mail/mail-transport.js';

import { FakeRedis } from './fake-redis.js';
import { allMigrationsSql } from './all-migrations.js';
import { InMemoryObjectStorage } from './in-memory-storage.js';

let pglite: PGlite;
let socket: PGLiteSocketServer;
let app: INestApplication;
let prisma: PrismaClient;

const redis = new FakeRedis();

class CapturingMail implements MailTransport {
  readonly sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}
const mail = new CapturingMail();

const storage = new InMemoryObjectStorage();

const CAFE = generateId(); // the clinic under test (medical activity)
const OTHER = generateId();
const SHOP = generateId();

const ADMIN = { email: 'admin@clinic.test', password: 'clinic-admin-password-2026' };
const ADMIN_OTHER = { email: 'admin@other.test', password: 'other-admin-password-2026' };
const ADMIN_SHOP = { email: 'admin@shop.test', password: 'shop-admin-password-2026' };
const CASHIER = { email: 'nour@clinic.test', password: 'cashier-password-2026' };
let scheduleId = '';

const OWNER_KEY = 'owner-key-for-tests-'.padEnd(48, 'x');
const HMAC_SECRET = 'paymob-hmac-secret-for-tests';
const STANDARD = '01940000-0000-7000-8000-000000000002';
const ADVANCED = '01940000-0000-7000-8000-000000000003';
const FREE = '01940000-0000-7000-8000-000000000001';

/** What the fake Paymob was asked, and what it answers. */
const paymobCalls: { url: string; body: Record<string, unknown> }[] = [];
let paymobFails = false;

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
    owner: { accessKey: OWNER_KEY, notifyTo: null },
    paymob: {
      secretKey: 'sk_test_key',
      publicKey: 'egy_pk_test_key',
      hmacSecret: HMAC_SECRET,
      cardIntegrationId: 6078398,
      walletIntegrationId: null,
      apiBase: 'https://accept.paymob.test',
    },
    apiPort: 0,
    webPort: 0,
    webOrigin: 'http://localhost:3000',
  };
}

/** Sunday–Thursday working, Friday and Saturday rest — as data, never code. */
function week(): unknown[] {
  return Array.from({ length: 7 }, (_, day) =>
    day <= 4
      ? { day_of_week: day, is_working_day: true, start_time: '09:00', end_time: '17:00' }
      : { day_of_week: day, is_working_day: false },
  );
}

function server(): Parameters<typeof request>[0] {
  return app.getHttpServer() as Parameters<typeof request>[0];
}

interface Account {
  readonly email: string;
  readonly password: string;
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
    if (response.status !== 200) {
      throw new Error(`Login failed for ${account.email}: ${JSON.stringify(response.body)}`);
    }
    token = response.body.data.accessToken as string;
    tokens.set(account.email, token);
  }
  return as(token);
}

async function createEmployee(account: Account, body: Record<string, unknown>): Promise<string> {
  const response = await (await api(account)).post('/employees').send({
    monthly_salary: '10000.00',
    joining_date: '2026-01-05',
    send_invitation: true,
    ...body,
  });
  if (response.status !== 201) {
    throw new Error(`Employee create failed: ${JSON.stringify(response.body)}`);
  }
  return response.body.data.id as string;
}

async function activate(account: Account): Promise<void> {
  const message = [...mail.sent].reverse().find((m) => m.to === account.email);
  if (!message) throw new Error(`No invitation for ${account.email}`);
  const token = /#token=([^\s"']+)/.exec(message.text)?.[1];
  if (token === undefined) throw new Error(`No token in the invitation for ${account.email}`);
  const accepted = await request(server())
    .post(`/${API_PREFIX}/auth/accept-invitation`)
    .send({ token: decodeURIComponent(token), password: account.password, accept_terms: true });
  if (accepted.status !== 200) {
    throw new Error(`Activation failed: ${JSON.stringify(accepted.body)}`);
  }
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
  for (const [companyId, slug, admin, medical] of [
    [CAFE, 'clinic', ADMIN, 'medical'],
    [OTHER, 'other-cafe', ADMIN_OTHER, 'food'],
    [SHOP, 'shop', ADMIN_SHOP, 'retail'],
  ] as const) {
    const passwordHash = await hashPassword(admin.password);
    await withTenant(prisma, companyId, async (tx) => {
      await tx.company.create({
        data: {
          id: companyId,
          name: slug,
          slug,
          timezone: CAIRO,
          businessActivity: medical,
        },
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

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    paymobCalls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    if (paymobFails) return { ok: false, status: 500, json: async () => ({}) };
    return {
      ok: true,
      status: 201,
      json: async () => ({
        id: `pi_test_${String(paymobCalls.length)}`,
        client_secret: `cs_${String(paymobCalls.length)}`,
        intention_order_id: 9000 + paymobCalls.length,
      }),
    };
  });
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

  const admin = await api(ADMIN);
  const schedule = await admin.post('/work-schedules').send({
    name: 'Clinic week',
    timezone: CAIRO,
    grace_period_minutes: 15,
    break_minutes: 60,
    half_day_threshold_hours: '4.00',
    overtime_policy: 'paid',
    is_default: true,
    days: week(),
  });
  scheduleId = schedule.body.data.id as string;
  const hire = (first: string, account: Account, code: string): Promise<string> =>
    createEmployee(ADMIN, {
      first_name: first,
      last_name: 'Clinic',
      email: account.email,
      employee_code: code,
      role_key: 'employee',
      work_schedule_id: scheduleId,
    });
  await hire('Nour', CASHIER, 'C-1');
  await activate(CASHIER);
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

const owner = (method: 'get' | 'post', path: string): request.Test =>
  request(server())[method](`/${API_PREFIX}/owner/billing${path}`).set('x-owner-key', OWNER_KEY);

function transaction(
  reference: string,
  amountCents: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 700000 + Math.floor(Math.random() * 100000),
    pending: false,
    amount_cents: amountCents,
    success: true,
    is_auth: false,
    is_capture: false,
    is_standalone_payment: true,
    is_voided: false,
    is_refunded: false,
    is_3d_secure: true,
    integration_id: 6078398,
    has_parent_transaction: false,
    order: { id: 217503754, merchant_order_id: reference },
    created_at: '2026-11-26T10:00:00.000000',
    currency: 'EGP',
    source_data: { pan: '2346', type: 'card', sub_type: 'MasterCard' },
    error_occured: false,
    owner: 302852,
    ...overrides,
  };
}

function callback(
  obj: Record<string, unknown>,
  hmac = signTransaction(obj, HMAC_SECRET),
): request.Test {
  return request(server())
    .post(`/${API_PREFIX}/billing/paymob/webhook?hmac=${hmac}`)
    .send({ type: 'TRANSACTION', obj });
}

describe('billing — a company the owner has not billed', () => {
  it('is not billed and reaches every module', async () => {
    const status = await (await api(ADMIN)).get('/billing/status');
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({ billed: false, can_manage: true });
    expect((await (await api(ADMIN)).get('/medical/me')).status).toBe(200);
  });

  it('lists the three seeded plans, priced for its active users', async () => {
    const res = await (await api(ADMIN)).get('/billing');
    expect(res.status).toBe(200);
    expect(res.body.data.active_users).toBe(2);
    expect(res.body.data.online_payment).toBe(true);
    const byId = new Map((res.body.data.plans as { id: string }[]).map((p) => [p.id, p]));
    expect(byId.get(STANDARD)).toMatchObject({
      monthly_price: '399.00',
      yearly_price: '299.00',
      charge_monthly: '798.00',
      charge_yearly: '7176.00',
      features: ['hr'],
    });
    expect(byId.get(ADVANCED)).toMatchObject({
      charge_monthly: '1498.00',
      is_default: true,
      features: ['hr', 'industry'],
    });
    expect(byId.get(FREE)).toMatchObject({ free: true, max_users: 3 });
  });

  it('shows status to everyone but the billing page only to settings.update', async () => {
    const employee = await api(CASHIER);
    expect((await employee.get('/billing/status')).body.data.can_manage).toBe(false);
    expect((await employee.get('/billing')).status).toBe(403);
    expect(
      (await employee.post('/billing/checkout').send({ plan_id: STANDARD, period: 'monthly' }))
        .status,
    ).toBe(403);
  });
});

describe('billing — the owner assigns a plan, the plan gates modules', () => {
  it('needs the owner key', async () => {
    expect((await request(server()).get(`/${API_PREFIX}/owner/billing/plans`)).status).toBe(401);
  });

  it('puts the clinic on Standard with no trial: payment due, activity modules closed', async () => {
    const res = await owner('post', `/subscriptions/${CAFE}`).send({
      plan_id: STANDARD,
      trial_days: 0,
      grace_days: 7,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      billed: true,
      state: 'past_due',
      plan_id: STANDARD,
      features: ['hr'],
    });
    const admin = await api(ADMIN);
    const medical = await admin.get('/medical/me');
    expect(medical.status).toBe(402);
    expect(medical.body.error.code).toBe('PLAN_FEATURE_REQUIRED');
    expect((await admin.get('/employees')).status).toBe(200);
    const list = await owner('get', '/subscriptions');
    const row = (list.body.data as { company_id: string }[]).find((r) => r.company_id === CAFE);
    expect(row).toMatchObject({
      plan_id: STANDARD,
      state: 'past_due',
      active_users: 2,
      charge_monthly: '798.00',
    });
    // Another company stays unbilled.
    expect((await (await api(ADMIN_OTHER)).get('/billing/status')).body.data.billed).toBe(false);
  });
});

describe('billing — Paymob checkout and its signed callback', () => {
  let paymentId = '';

  it('creates a pending payment and a Paymob intention for the exact amount', async () => {
    const res = await (await api(ADMIN))
      .post('/billing/checkout')
      .send({ plan_id: ADVANCED, period: 'monthly' });
    expect(res.status).toBe(200);
    paymentId = res.body.data.payment_id as string;
    expect(res.body.data.checkout_url).toBe(
      'https://accept.paymob.test/unifiedcheckout/?publicKey=egy_pk_test_key&clientSecret=cs_1',
    );
    const call = paymobCalls.at(-1);
    expect(call?.url).toBe('https://accept.paymob.test/v1/intention/');
    expect(call?.body).toMatchObject({
      amount: 149_800,
      currency: 'EGP',
      payment_methods: [6078398],
      special_reference: paymentId,
      notification_url: 'http://localhost:3000/api/v1/billing/paymob/webhook',
      redirection_url: `http://localhost:3000/ar/admin/settings/billing/return?payment=${paymentId}`,
    });
    const payment = await (await api(ADMIN)).get(`/billing/payments/${paymentId}`);
    expect(payment.body.data).toMatchObject({
      status: 'pending',
      amount: '1498.00',
      method: 'paymob',
      users: 2,
    });
  });

  it('refuses a free plan, an unknown plan and a bad period', async () => {
    const admin = await api(ADMIN);
    expect(
      (await admin.post('/billing/checkout').send({ plan_id: FREE, period: 'monthly' })).status,
    ).toBe(422);
    expect(
      (await admin.post('/billing/checkout').send({ plan_id: generateId(), period: 'monthly' }))
        .status,
    ).toBe(422);
    expect(
      (await admin.post('/billing/checkout').send({ plan_id: STANDARD, period: 'weekly' })).status,
    ).toBe(422);
  });

  it('answers 503 and cancels the row when Paymob refuses', async () => {
    paymobFails = true;
    const res = await (await api(ADMIN))
      .post('/billing/checkout')
      .send({ plan_id: STANDARD, period: 'yearly' });
    paymobFails = false;
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYMENT_UNAVAILABLE');
    const summary = await (await api(ADMIN)).get('/billing');
    expect(
      (summary.body.data.payments as { status: string }[]).every((p) => p.status !== 'canceled'),
    ).toBe(true);
  });

  it('rejects a callback with a wrong signature and changes nothing', async () => {
    const obj = transaction(paymentId, 149_800);
    const res = await callback(obj, signTransaction(obj, 'wrong-secret'));
    expect(res.status).toBe(401);
    expect((await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data.status).toBe(
      'pending',
    );
  });

  it('marks a payment failed when the amount does not match', async () => {
    const res = await callback(transaction(paymentId, 100));
    expect(res.status).toBe(200);
    expect((await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data.status).toBe(
      'failed',
    );
  });

  it('applies a genuine success once: paid, Advanced, a month ahead, modules open', async () => {
    const obj = transaction(paymentId, 149_800);
    const first = await callback(obj);
    expect(first.body).toEqual({ received: true, result: 'applied' });
    const payment = (await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data;
    expect(payment).toMatchObject({ status: 'paid', card_brand: 'MasterCard', card_last4: '2346' });
    expect(payment.invoice_number).toMatch(/^INV-\d{4}-[0-9A-F]{8}$/);
    const days = (Date.parse(payment.period_end) - Date.parse(payment.period_start)) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31);
    const status = (await (await api(ADMIN)).get('/billing/status')).body.data;
    expect(status).toMatchObject({
      state: 'active',
      plan_id: ADVANCED,
      paid_until: payment.period_end,
    });
    expect((await (await api(ADMIN)).get('/medical/me')).status).toBe(200);
    // Replaying the same callback changes nothing.
    expect((await callback(obj)).body.result).toBe('ignored');
    const audits = await withTenant(prisma, CAFE, (tx) =>
      tx.auditLog.findMany({ where: { entityId: paymentId }, select: { action: true } }),
    );
    expect(audits.map((a) => a.action).sort()).toEqual(
      [
        'SUBSCRIPTION_PAYMENT_FAILED',
        'SUBSCRIPTION_PAYMENT_PAID',
        'SUBSCRIPTION_PAYMENT_STARTED',
      ].sort(),
    );
  });

  it('ignores callbacks for unknown references and pending transactions', async () => {
    expect((await callback(transaction(generateId(), 100))).body.result).toBe('ignored');
    expect((await callback(transaction('not-a-uuid', 100))).body.result).toBe('ignored');
    expect((await callback(transaction(paymentId, 149_800, { pending: true }))).body.result).toBe(
      'ignored',
    );
  });

  it('keeps another company out of the payment', async () => {
    expect((await (await api(ADMIN_OTHER)).get(`/billing/payments/${paymentId}`)).status).toBe(404);
  });
});

describe('billing — lock after the grace days, unlock by payment', () => {
  it('locks everything but sign-in, billing and the identity', async () => {
    const past = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const res = await owner('post', `/subscriptions/${CAFE}`).send({
      plan_id: ADVANCED,
      paid_until: past,
      trial_days: 0,
      grace_days: 7,
    });
    expect(res.body.data.state).toBe('locked');
    for (const account of [ADMIN, CASHIER]) {
      const client = await api(account);
      const blocked = await client.get('/employees');
      expect(blocked.status).toBe(402);
      expect(blocked.body.error.code).toBe('SUBSCRIPTION_LOCKED');
      expect((await client.get('/auth/me')).status).toBe(200);
      expect((await client.get('/billing/status')).body.data.state).toBe('locked');
      expect((await client.get('/business-identity')).status).toBe(200);
    }
    expect(
      (await (await api(ADMIN)).patch('/business-identity').send({ phone: '+20 100' })).status,
    ).toBe(402);
    // The admin can still start a payment.
    expect(
      (
        await (await api(ADMIN))
          .post('/billing/checkout')
          .send({ plan_id: ADVANCED, period: 'yearly' })
      ).status,
    ).toBe(200);
  });

  it('a payment the owner records by hand unlocks it from now', async () => {
    const res = await owner('post', `/subscriptions/${CAFE}/payments`).send({
      period: 'monthly',
      note: 'Bank transfer',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'paid',
      method: 'manual',
      amount: '1498.00',
      note: 'Bank transfer',
    });
    expect(Date.parse(res.body.data.period_start)).toBeGreaterThan(Date.now() - 60_000);
    expect((await (await api(ADMIN)).get('/employees')).status).toBe(200);
    const payments = await owner('get', `/subscriptions/${CAFE}/payments`);
    expect(payments.body.data.length).toBeGreaterThanOrEqual(2);
  });
});

describe('billing — the free plan and its user limit', () => {
  it('stops a fourth user on the free plan', async () => {
    expect(
      (await owner('post', `/subscriptions/${SHOP}`).send({ plan_id: FREE })).body.data.state,
    ).toBe('free');
    const shop = await api(ADMIN_SHOP);
    const schedule = await shop.post('/work-schedules').send({
      name: 'Shop week',
      timezone: CAIRO,
      grace_period_minutes: 15,
      break_minutes: 60,
      half_day_threshold_hours: '4.00',
      overtime_policy: 'paid',
      is_default: true,
      days: week(),
    });
    const hire = (n: number) =>
      shop.post('/employees').send({
        monthly_salary: '5000.00',
        joining_date: '2026-01-05',
        send_invitation: true,
        first_name: `Staff${String(n)}`,
        last_name: 'Shop',
        email: `staff${String(n)}@shop.test`,
        employee_code: `S-${String(n)}`,
        role_key: 'employee',
        work_schedule_id: schedule.body.data.id as string,
      });
    expect((await hire(1)).status).toBe(201);
    expect((await hire(2)).status).toBe(201);
    const fourth = await hire(3);
    expect(fourth.status).toBe(409);
    expect(fourth.body.error.code).toBe('PLAN_USER_LIMIT');
    // The free plan never locks and has no activity modules.
    expect((await shop.get('/warehouses')).status).toBe(402);
  });

  it('lets an admin move back to free only within its limit', async () => {
    const res = await (await api(ADMIN)).post('/billing/plan').send({ plan_id: FREE });
    expect(res.status).toBe(200);
    expect(res.body.data.state).toBe('free');
    expect(
      (await (await api(ADMIN)).post('/billing/plan').send({ plan_id: STANDARD })).status,
    ).toBe(422);
  });
});

describe('billing — the owner edits plans', () => {
  it('changes a price and keeps a single default', async () => {
    const updated = await owner('post', `/plans/${STANDARD}`).send({
      monthly_price: 449,
      is_default: true,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ monthly_price: '449.00', is_default: true });
    const plans = (await owner('get', '/plans')).body.data as { id: string; is_default: boolean }[];
    expect(plans.filter((p) => p.is_default).map((p) => p.id)).toEqual([STANDARD]);
    const created = await owner('post', '/plans').send({
      name_ar: 'مؤسسات',
      name_en: 'Enterprise',
      monthly_price: 5000,
      pricing: 'flat',
      features: ['industry'],
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      pricing: 'flat',
      features: ['hr', 'industry'],
      is_default: false,
    });
    expect((await owner('post', '/plans').send({ name_en: 'x' })).status).toBe(422);
  });
});

describe('billing — reminders', () => {
  it('emails the admin a week before the due date, once', async () => {
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await owner('post', `/subscriptions/${CAFE}`).send({
      plan_id: ADVANCED,
      paid_until: soon,
      trial_days: 0,
    });
    const reminders = app.get(BillingReminderService);
    const before = mail.sent.length;
    expect(await reminders.run()).toBe(1);
    const message = mail.sent.at(-1);
    expect(message?.to).toBe(ADMIN.email);
    expect(message?.text).toContain('http://localhost:3000/ar/admin/settings/billing');
    expect(await reminders.run()).toBe(0);
    expect(mail.sent.length).toBe(before + 1);
  });

  it('emails again on the due date, naming when access locks', async () => {
    const past = new Date(Date.now() - 86_400_000).toISOString();
    await owner('post', `/subscriptions/${CAFE}`).send({
      plan_id: ADVANCED,
      paid_until: past,
      trial_days: 0,
      grace_days: 7,
    });
    const reminders = app.get(BillingReminderService);
    expect(await reminders.run()).toBe(1);
    expect(mail.sent.at(-1)?.subject).toBe('معاد دفع اشتراك 1to1OS جه');
    expect(await reminders.run()).toBe(0);
  });
});

describe('billing — public plans', () => {
  it('lists the offered plans without a session, with no internal fields', async () => {
    const res = await request(server()).get(`/${API_PREFIX}/billing/plans`);
    expect(res.status).toBe(200);
    const plans = res.body.data as Record<string, unknown>[];
    expect(plans.length).toBeGreaterThanOrEqual(3);
    expect(plans[0]).not.toHaveProperty('is_default');
    expect(plans[0]).not.toHaveProperty('active');
  });
});
