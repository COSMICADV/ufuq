/**
 * Business billing through XPay, end to end: a hosted Checkout Session, and
 * the webhook signed with HMAC-SHA256 over the raw bytes (XPay-Signature:
 * t=…,v1=…). XPay itself is faked at `fetch`.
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
import { signPayload } from '../src/billing/xpay.js';
import { registerBodyParsers } from '../src/body-parsers.js';
import type { NestExpressApplication } from '@nestjs/platform-express';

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
const WHSEC = 'whsec_test_signing_secret';
const STANDARD = '01940000-0000-7000-8000-000000000002';
const ADVANCED = '01940000-0000-7000-8000-000000000003';

/** What the fake Paymob was asked, and what it answers. */
const paymobCalls: { url: string; body: Record<string, unknown> }[] = [];
const paymobFails = false;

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
    paymob: null,
    xpay: { secretKey: 'sk_test_key', webhookSecret: WHSEC, apiBase: 'https://api.xpay.test' },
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
    const n = String(paymobCalls.length);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: `cs_test_${n}`, url: `https://checkout.xpay.test/c/cs_test_${n}` }),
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
  app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  registerBodyParsers(app as NestExpressApplication);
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

const ADV_MONTHLY_2_USERS = 149_800;

function deliver(
  event: Record<string, unknown>,
  opts: { secret?: string; t?: number; tamper?: boolean } = {},
): request.Test {
  const raw = JSON.stringify(event);
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  const sig = signPayload(raw, t, opts.secret ?? WHSEC);
  return request(server())
    .post(`/${API_PREFIX}/billing/xpay/webhook`)
    .set('content-type', 'application/json')
    .set('xpay-signature', `t=${String(t)},v1=${sig}`)
    .send(opts.tamper ? raw.replace('149800', '100') : raw);
}

const completed = (
  session: string,
  paymentId: string,
  amount: number,
  extra: Record<string, unknown> = {},
) => ({
  id: `evt_${session}_${String(amount)}`,
  type: 'checkout.session.completed',
  data: {
    object: {
      id: session,
      object: 'checkout.session',
      status: 'complete',
      paymentStatus: 'paid',
      amountTotal: amount,
      currency: 'EGP',
      metadata: { payment_id: paymentId },
      paymentIntent: { id: 'pi_test_1' },
      ...extra,
    },
  },
});

describe('billing via XPay', () => {
  let paymentId = '';
  let session = '';

  it('creates a hosted session for the exact amount, with our ids in metadata', async () => {
    const summary = await (await api(ADMIN)).get('/billing');
    expect(summary.body.data).toMatchObject({ online_payment: true, provider: 'xpay' });
    const res = await (await api(ADMIN))
      .post('/billing/checkout')
      .send({ plan_id: ADVANCED, period: 'monthly' });
    expect(res.status).toBe(200);
    paymentId = res.body.data.payment_id as string;
    session = 'cs_test_1';
    expect(res.body.data.checkout_url).toBe('https://checkout.xpay.test/c/cs_test_1');
    const call = paymobCalls.at(-1);
    expect(call?.url).toBe('https://api.xpay.test/checkout/sessions');
    expect(call?.body).toMatchObject({
      uiMode: 'hosted',
      lineItems: [{ priceData: { unitAmount: ADV_MONTHLY_2_USERS, currency: 'EGP' }, quantity: 1 }],
      metadata: { payment_id: paymentId, company_id: CAFE },
      afterCompletion: {
        type: 'redirect',
        redirect: {
          url: `http://localhost:3000/ar/admin/settings/billing/return?payment=${paymentId}`,
        },
      },
    });
    expect(
      (await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data,
    ).toMatchObject({ status: 'pending', method: 'xpay' });
  });

  it('refuses a wrong key, a stale timestamp, tampered bytes and a missing header', async () => {
    const event = completed(session, paymentId, ADV_MONTHLY_2_USERS);
    expect((await deliver(event, { secret: 'whsec_wrong' })).status).toBe(400);
    expect((await deliver(event, { t: Math.floor(Date.now() / 1000) - 600 })).status).toBe(400);
    expect((await deliver(event, { tamper: true })).status).toBe(400);
    expect(
      (await request(server()).post(`/${API_PREFIX}/billing/xpay/webhook`).send(event)).status,
    ).toBe(400);
    expect((await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data.status).toBe(
      'pending',
    );
  });

  it('ignores an event for another session or an unpaid completion', async () => {
    expect(
      (await deliver(completed('cs_test_other', paymentId, ADV_MONTHLY_2_USERS))).body.result,
    ).toBe('ignored');
    expect(
      (
        await deliver(
          completed(session, paymentId, ADV_MONTHLY_2_USERS, { paymentStatus: 'unpaid' }),
        )
      ).body.result,
    ).toBe('ignored');
  });

  it('applies a paid completion once and opens the activity modules', async () => {
    const event = completed(session, paymentId, ADV_MONTHLY_2_USERS);
    expect((await deliver(event)).body).toEqual({ received: true, result: 'applied' });
    expect(
      (await (await api(ADMIN)).get(`/billing/payments/${paymentId}`)).body.data,
    ).toMatchObject({ status: 'paid', method: 'xpay' });
    expect((await (await api(ADMIN)).get('/billing/status')).body.data).toMatchObject({
      state: 'active',
      plan_id: ADVANCED,
    });
    expect((await deliver(event)).body.result).toBe('ignored');
    const row = await withTenant(prisma, CAFE, (tx) =>
      tx.subscriptionPayment.findUnique({ where: { id: paymentId } }),
    );
    expect(row?.xpayPaymentIntentId).toBe('pi_test_1');
  });

  it('fails a payment whose amount does not match, and cancels an expired one', async () => {
    const a = await (await api(ADMIN))
      .post('/billing/checkout')
      .send({ plan_id: STANDARD, period: 'monthly' });
    expect(
      (await deliver(completed('cs_test_2', a.body.data.payment_id as string, 100))).body.result,
    ).toBe('applied');
    expect(
      (await (await api(ADMIN)).get(`/billing/payments/${a.body.data.payment_id as string}`)).body
        .data.status,
    ).toBe('failed');
    const b = await (await api(ADMIN))
      .post('/billing/checkout')
      .send({ plan_id: STANDARD, period: 'monthly' });
    const expired = {
      id: 'evt_exp',
      type: 'checkout.session.expired',
      data: { object: { id: 'cs_test_3', metadata: { payment_id: b.body.data.payment_id } } },
    };
    expect((await deliver(expired)).body.result).toBe('applied');
    expect(
      (await (await api(ADMIN)).get(`/billing/payments/${b.body.data.payment_id as string}`)).body
        .data.status,
    ).toBe('canceled');
  });

  it('keeps the Paymob callback closed when Paymob is not configured', async () => {
    expect(
      (
        await request(server())
          .post(`/${API_PREFIX}/billing/paymob/webhook?hmac=00`)
          .send({ obj: {} })
      ).status,
    ).toBe(404);
  });
});
