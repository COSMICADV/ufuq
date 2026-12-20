/**
 * Business — Supermarket, phase 3 end-to-end: customers, promotions, credit
 * accounts, offline sales and e-receipts.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - customers are found by any way of typing their phone; one per number;
 *     only the owner gives credit;
 *   - promotions (a percentage, N for a price) are applied by the server to
 *     lines at their own price, and only on their days;
 *   - buying on account needs a credit limit; beyond it, a supervisor; a
 *     return and a void come off the balance; a cash payment goes into the
 *     drawer; statements and who owes what add up;
 *   - an offline sale keeps what the till charged and is marked for review
 *     when the server would have charged otherwise, even if stock is short;
 *   - with e-receipts on, each sale is a receipt chained to the last; the
 *     sender submits, records refusals, and retries when the tax authority
 *     cannot be reached; secrets are never returned;
 *   - another company sees nothing.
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
import { ETA_FETCH, EtaRunner } from '../src/supermarket/eta.service.js';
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

/** A stand-in for the tax authority: a token, then whatever `etaMode` says. */
let etaMode: 'accept' | 'reject' | 'down' = 'accept';
const etaCalls: { url: string; body: string; headers: Record<string, string> }[] = [];
const fakeEta = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const body = typeof init?.body === 'string' ? init.body : '';
  etaCalls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
  const reply = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  if (etaMode === 'down') return reply(503, { error: 'maintenance' });
  if (url.endsWith('/connect/token')) return reply(200, { access_token: 'tok', expires_in: 3600 });
  const receipts = (JSON.parse(body) as { receipts: { header: { uuid: string } }[] }).receipts;
  return etaMode === 'accept'
    ? reply(202, {
        submissionId: 'sub-1',
        acceptedDocuments: receipts.map((r) => ({ uuid: r.header.uuid })),
        rejectedDocuments: [],
      })
    : reply(202, {
        submissionId: 'sub-2',
        acceptedDocuments: [],
        rejectedDocuments: receipts.map((r) => ({ uuid: r.header.uuid, error: { code: 'x' } })),
      });
}) as typeof fetch;

const MARKET = generateId();
const OTHER_MARKET = generateId();
const CAFE = generateId();

interface Account {
  readonly email: string;
  readonly password: string;
}

const OWNER = { email: 'owner@market.test', password: 'market-owner-password-2026' };
const OWNER_OTHER = { email: 'owner@other-market.test', password: 'other-owner-password-2026' };
const OWNER_CAFE = { email: 'owner@cafe.test', password: 'cafe-owner-password-2026' };
const CASHIER = { email: 'cashier@market.test', password: 'cashier-password-2026' };
const SUPERVISOR = { email: 'supervisor@market.test', password: 'supervisor-password-2026' };
const BUYER = { email: 'buyer@market.test', password: 'buyer-password-2026' };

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
    [MARKET, 'market', OWNER, 'supermarket'],
    [OTHER_MARKET, 'other-market', OWNER_OTHER, 'supermarket'],
    [CAFE, 'cafe', OWNER_CAFE, 'food'],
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
const staff = { cashier: '', supervisor: '', buyer: '' };

async function hire(first: string, account: Account, code: string): Promise<string> {
  const response = await (await api(OWNER)).post('/employees').send({
    first_name: first,
    last_name: 'Market',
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
    .overrideProvider(ETA_FETCH)
    .useValue(fakeEta)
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
    name: 'Market week',
    timezone: CAIRO,
    grace_period_minutes: 15,
    break_minutes: 30,
    half_day_threshold_hours: '4.00',
    overtime_policy: 'paid',
    is_default: true,
    days: week(),
  });
  scheduleId = schedule.body.data.id as string;
  staff.cashier = await hire('Sara', CASHIER, 'C-1');
  staff.supervisor = await hire('Nour', SUPERVISOR, 'S-1');
  staff.buyer = await hire('Bassem', BUYER, 'B-1');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

let branchA = '';
let storeA = '';
let cash = '';
let card = '';
let onAccount = '';
let supervisorUser = '';
let customer = '';
const product = { rice: '', milk: '', oil: '' };

const key = (): string => generateId().replace(/-/g, '');
const ISO_DAY = ((new Date().getUTCDay() + 6) % 7) + 1;
const OTHER_DAY = (ISO_DAY % 7) + 1;

async function stockOf(productId: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.productStock.findFirst({ where: { productId, warehouseId: storeA } });
    return row ? row.quantity.toString() : '0';
  });
}

async function balance(): Promise<string> {
  return (await (await api(OWNER)).get(`/supermarket/customers/${customer}`)).body.data
    .balance as string;
}

describe('phase 3 — setup', () => {
  it('sets up a branch, products, payment methods and the team', async () => {
    const owner = await api(OWNER);
    const w = await owner
      .post('/warehouses')
      .send({ name_ar: 'Store', name_en: 'Store', type: 'branch' });
    storeA = w.body.data.id as string;
    const b = await owner.post('/restaurant/branches').send({ name: 'Nasr City' });
    branchA = (b.body.data as { id: string; name: string }[]).find(
      (x) => x.name === 'Nasr City',
    )!.id;
    await owner
      .patch(`/restaurant/branches/${branchA}`)
      .send({ warehouse_id: storeA, tax_rate: '14.00' });
    for (const [k, sku, price, qty] of [
      ['rice', 'RICE-1', '45.00', '100'],
      ['milk', 'MILK-1', '38.00', '100'],
      ['oil', 'OIL-1', '92.50', '0'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: k,
        name_en: k,
        sku,
        unit: 'piece',
        cost_price: '20.00',
        selling_price: price,
        ...(qty !== '0'
          ? { initial_stock: { warehouse_id: storeA, quantity: qty, unit_cost: '20.00' } }
          : {}),
      });
      product[k] = r.body.data.id as string;
    }
    const methods = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Card', kind: 'card' });
    card = (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'card')!.id;
    cash = (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'cash')!.id;
    for (const [id, role] of [
      [staff.cashier, 'cashier'],
      [staff.supervisor, 'supervisor'],
      [staff.buyer, 'buyer'],
    ] as const) {
      await owner
        .put(`/restaurant/staff/${id}`)
        .send({ branch_id: branchA, role, working_days: [1, 2, 3, 4, 5, 6, 7] });
    }
    const supervisor = await api(SUPERVISOR);
    await supervisor
      .put('/supermarket/me/pin')
      .send({ pin: '4826', password: SUPERVISOR.password });
    supervisorUser = (await supervisor.get('/supermarket/me')).body.data.user_id as string;
    const opened = await (await api(CASHIER))
      .post('/supermarket/shifts')
      .send({ opening_cash: '100.00' });
    expect(opened.status).toBe(201);
  });
});

describe('phase 3 — customers', () => {
  it('a cashier adds a customer by phone; the same number is one customer', async () => {
    const cashier = await api(CASHIER);
    const r = await cashier
      .post('/supermarket/customers')
      .send({ phone: '0100 123 4567', name: 'Laila Adel' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      phone: '201001234567',
      balance: '0.00',
      credit_limit: '0.00',
    });
    customer = r.body.data.id as string;
    expect(
      (
        await cashier
          .post('/supermarket/customers')
          .send({ phone: '+20 100 123 4567', name: 'Again' })
      ).body.error.fields.phone,
    ).toEqual(['already_taken']);
    const found = await cashier.get('/supermarket/customers/lookup?phone=00201001234567');
    expect(found.body.data.id).toBe(customer);
    expect((await cashier.get('/supermarket/customers/lookup?phone=01111111111')).status).toBe(404);
  });

  it('only the owner gives credit', async () => {
    expect(
      (
        await (await api(CASHIER))
          .patch(`/supermarket/customers/${customer}`)
          .send({ credit_limit: '500.00' })
      ).status,
    ).toBe(403);
    const r = await (await api(OWNER))
      .patch(`/supermarket/customers/${customer}`)
      .send({ credit_limit: '500.00' });
    expect(r.body.data).toMatchObject({ credit_limit: '500.00', available: '500.00' });
    const me = (await (await api(CASHIER)).get('/supermarket/me')).body.data;
    const account = (me.methods as { id: string; on_account: boolean }[]).find((m) => m.on_account);
    expect(account).toBeTruthy();
    onAccount = account!.id;
  });
});

describe('phase 3 — promotions', () => {
  it('only pricing staff set promotions; the till sees the ones for its branch', async () => {
    expect(
      (
        await (await api(CASHIER))
          .post('/supermarket/promotions')
          .send({ name: 'XY', kind: 'percent', percent: '10', product_ids: [product.rice] })
      ).status,
    ).toBe(403);
    const buyer = await api(BUYER);
    const pct = await buyer
      .post('/supermarket/promotions')
      .send({ name: 'Rice week', kind: 'percent', percent: '10', product_ids: [product.rice] });
    expect(pct.status).toBe(201);
    expect(pct.body.data.status).toBe('running');
    await buyer.post('/supermarket/promotions').send({
      name: 'Milk 3 for 100',
      kind: 'multibuy',
      bundle_qty: 3,
      bundle_price: '100.00',
      product_ids: [product.milk],
    });
    await buyer.post('/supermarket/promotions').send({
      name: 'Not today',
      kind: 'percent',
      percent: '50',
      product_ids: [product.milk],
      days: [OTHER_DAY],
    });
    const bad = await buyer
      .post('/supermarket/promotions')
      .send({ name: 'Bad', kind: 'multibuy', product_ids: [product.milk] });
    expect(bad.body.error.fields.bundle_qty).toEqual(['required']);
    const till = (await (await api(CASHIER)).get('/supermarket/promotions/till')).body
      .data as unknown[];
    expect(till).toHaveLength(3);
  });

  it('the server takes promotions off lines at their own price, and only on their days', async () => {
    const sale = await (await api(CASHIER)).post('/supermarket/sales').send({
      client_key: key(),
      lines: [
        { product_id: product.rice, quantity: '2' },
        { product_id: product.milk, quantity: '3' },
      ],
      payments: [{ method_id: cash, amount: '181.00' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({
      total: '181.00',
      subtotal: '204.00',
      discount: '23.00',
      price_changed: false,
    });
    expect(
      sale.body.data.lines.map((l: { discount: string; promotion: string }) => [
        l.discount,
        l.promotion,
      ]),
    ).toEqual([
      ['9.00', 'Rice week'],
      ['14.00', 'Milk 3 for 100'],
    ]);
  });
});

describe('phase 3 — credit', () => {
  it('buys on account within the limit, and beyond it only with a supervisor', async () => {
    const cashier = await api(CASHIER);
    const within = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      customer_id: customer,
      lines: [{ product_id: product.rice, quantity: '5' }],
      payments: [{ method_id: onAccount, amount: '202.50' }],
    });
    expect(within.status).toBe(201);
    expect(within.body.data.customer.id).toBe(customer);
    expect(await balance()).toBe('202.50');
    const basket = (approval?: unknown) => ({
      client_key: key(),
      customer_id: customer,
      lines: [{ product_id: product.rice, quantity: '8' }],
      payments: [{ method_id: onAccount, amount: '324.00' }],
      ...(approval ? { approval } : {}),
    });
    expect(
      (await cashier.post('/supermarket/sales').send(basket())).body.error.fields.approval,
    ).toEqual(['required']);
    const over = await cashier
      .post('/supermarket/sales')
      .send(basket({ user_id: supervisorUser, pin: '4826' }));
    expect(over.status).toBe(201);
    expect(await balance()).toBe('526.50');
    // Voided: off the account again.
    const voided = await cashier
      .post(`/supermarket/sales/${over.body.data.id as string}/void`)
      .send({ note: 'Wrong customer', approval: { user_id: supervisorUser, pin: '4826' } });
    expect(voided.status).toBe(201);
    expect(await balance()).toBe('202.50');
    // A return given back on account comes off the balance too.
    const back = await cashier
      .post(`/supermarket/sales/${within.body.data.id as string}/returns`)
      .send({
        client_key: key(),
        lines: [{ line_id: within.body.data.lines[0].id, quantity: '1', restock: true }],
        refunds: [{ method_id: onAccount, amount: '40.50' }],
        note: 'Torn bag',
        approval: { user_id: supervisorUser, pin: '4826' },
      });
    expect(back.status).toBe(201);
    expect(await balance()).toBe('162.00');
  });

  it('needs a customer with credit, and a customer to begin with', async () => {
    const cashier = await api(CASHIER);
    const none = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.milk, quantity: '1' }],
      payments: [{ method_id: onAccount, amount: '38.00' }],
    });
    expect(none.body.error.fields.customer_id).toEqual(['required']);
    const plain = await cashier
      .post('/supermarket/customers')
      .send({ phone: '01222222222', name: 'No credit' });
    const refused = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      customer_id: plain.body.data.id,
      lines: [{ product_id: product.milk, quantity: '1' }],
      payments: [{ method_id: onAccount, amount: '38.00' }],
    });
    expect(refused.body.error.fields.customer_id).toEqual(['no_credit']);
  });

  it('a cash payment comes off the balance and goes into the drawer', async () => {
    const cashier = await api(CASHIER);
    const before = (await cashier.get('/supermarket/shifts/current')).body.data;
    const body = { client_key: key(), method_id: cash, amount: '100.00' };
    const paid = await cashier.post(`/supermarket/customers/${customer}/payments`).send(body);
    expect(paid.status).toBe(201);
    expect(paid.body.data.balance).toBe('62.00');
    await cashier.post(`/supermarket/customers/${customer}/payments`).send(body);
    expect(await balance()).toBe('62.00');
    const after = (await cashier.get('/supermarket/shifts/current')).body.data;
    expect(Number(after.expected_cash) - Number(before.expected_cash)).toBe(100);
    expect(
      (
        await cashier
          .post(`/supermarket/customers/${customer}/payments`)
          .send({ client_key: key(), method_id: cash, amount: '500.00' })
      ).body.error.fields.amount,
    ).toEqual(['too_large']);
  });

  it('a statement and the list of who owes add up', async () => {
    const owner = await api(OWNER);
    const month = new Intl.DateTimeFormat('en-CA', {
      timeZone: CAIRO,
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    const statement = (
      await owner.get(`/supermarket/customers/${customer}/statement?month=${month}`)
    ).body.data;
    expect(statement).toMatchObject({ opening: '0.00', closing: '62.00' });
    expect(statement.entries.map((e: { kind: string }) => e.kind)).toEqual([
      'sale',
      'sale',
      'void',
      'refund',
      'payment',
    ]);
    const owing = (await owner.get('/supermarket/customers?owing=true')).body.data as {
      id: string;
      oldest_unpaid_days: number;
    }[];
    expect(owing.map((c) => c.id)).toEqual([customer]);
    expect(owing[0]?.oldest_unpaid_days).toBe(0);
    const adjusted = await owner
      .post(`/supermarket/customers/${customer}/adjustments`)
      .send({ amount: '-2.00', note: 'Rounding' });
    expect(adjusted.body.data.balance).toBe('60.00');
  });
});

describe('phase 3 — offline', () => {
  it('keeps what the till charged, marks a difference for review, and records it even when stock is short', async () => {
    const cashier = await api(CASHIER);
    const soldAt = new Date(Date.now() - 1_000).toISOString();
    const same = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      offline: true,
      sold_at: soldAt,
      lines: [{ product_id: product.rice, quantity: '1', charged: '40.50' }],
      payments: [{ method_id: cash, amount: '40.50' }],
    });
    expect(same.status).toBe(201);
    expect(same.body.data).toMatchObject({
      offline: true,
      sold_at: soldAt,
      price_review: false,
      total: '40.50',
    });
    const stale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      offline: true,
      sold_at: soldAt,
      lines: [{ product_id: product.oil, quantity: '1', unit_price: '90.00', charged: '90.00' }],
      payments: [{ method_id: cash, amount: '90.00' }],
    });
    expect(stale.status).toBe(201);
    expect(stale.body.data).toMatchObject({ price_review: true, total: '90.00' });
    // The books held none: nothing more to take, and the sale is left for review.
    expect(await stockOf(product.oil)).toBe('0');
  });
});

describe('phase 3 — e-receipts', () => {
  it('the owner turns e-receipts on only with the tax details; secrets never come back', async () => {
    const owner = await api(OWNER);
    expect((await (await api(CASHIER)).get('/supermarket/e-receipts/settings')).status).toBe(403);
    const missing = await owner.patch('/supermarket/e-receipts/settings').send({ enabled: true });
    expect(missing.body.error.fields).toMatchObject({
      rin: ['required'],
      client_secret: ['required'],
    });
    const on = await owner.patch('/supermarket/e-receipts/settings').send({
      enabled: true,
      rin: '123456789',
      trade_name: 'Market Test',
      activity_code: '4711',
      default_item_code: 'EG-123456789-1',
      client_id: 'client-1',
      client_secret: 'very-secret',
    });
    expect(on.body.data).toMatchObject({ enabled: true, has_secret: true });
    expect(JSON.stringify(on.body.data)).not.toContain('very-secret');
    const pos = await owner.put(`/supermarket/e-receipts/pos/${branchA}`).send({
      branch_code: '0',
      governate: 'Cairo',
      region_city: 'Nasr City',
      street: 'Abbas El Akkad',
      building_number: '10',
      device_serial: 'POS-001',
      pre_shared_key: 'psk-secret',
    });
    expect(pos.body.data.pos[0]).toMatchObject({ configured: true, has_key: true });
    expect(JSON.stringify(pos.body.data)).not.toContain('psk-secret');
  });

  it('each sale is a receipt chained to the last', async () => {
    const cashier = await api(CASHIER);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const sale = await cashier.post('/supermarket/sales').send({
        client_key: key(),
        lines: [{ product_id: product.rice, quantity: '2' }],
        payments: [{ method_id: card, amount: '81.00' }],
      });
      expect(sale.body.data.e_receipt.status).toBe('queued');
      ids.push(sale.body.data.id as string);
    }
    const rows = await withTenant(prisma, MARKET, (tx) =>
      tx.etaReceipt.findMany({ where: { saleId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
    );
    expect(rows[0]?.previousUuid).toBe('');
    expect(rows[1]?.previousUuid).toBe(rows[0]?.uuid);
    const doc = JSON.parse(rows[0]!.document) as {
      documentType: { receiptType: string };
      paymentMethod: string;
      itemData: { commercialDiscountData?: unknown[] }[];
    };
    expect(doc).toMatchObject({ documentType: { receiptType: 's' }, paymentMethod: 'V' });
    expect(doc.itemData[0]?.commercialDiscountData).toHaveLength(1);
  });

  it('the sender submits, records refusals, and retries when the tax authority is down', async () => {
    const runner = app.get(EtaRunner);
    etaMode = 'down';
    await runner.runAll();
    let rows = await withTenant(prisma, MARKET, (tx) =>
      tx.etaReceipt.findMany({ orderBy: { createdAt: 'asc' } }),
    );
    expect(rows.every((r) => r.status === 'queued' && r.attempts === 1 && r.lastError)).toBe(true);
    // Due again now.
    await withTenant(prisma, MARKET, (tx) =>
      tx.etaReceipt.updateMany({ data: { nextAttemptAt: new Date(0) } }),
    );
    etaMode = 'accept';
    await runner.runAll();
    rows = await withTenant(prisma, MARKET, (tx) =>
      tx.etaReceipt.findMany({ orderBy: { createdAt: 'asc' } }),
    );
    expect(rows.map((r) => r.status)).toEqual(['submitted', 'submitted']);
    const submit = etaCalls.find((c) => c.url.endsWith('/api/v1/receiptsubmissions'));
    expect(submit?.body.startsWith('{"receipts":[{"header"')).toBe(true);
    const token = etaCalls.find((c) => c.url.endsWith('/connect/token'));
    expect(token?.headers.posserial).toBe('POS-001');
    // A refusal is recorded, and the owner can send it again.
    etaMode = 'reject';
    const cashier = await api(CASHIER);
    await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.milk, quantity: '1' }],
      payments: [{ method_id: cash, amount: '38.00' }],
    });
    await runner.runAll();
    const owner = await api(OWNER);
    const invalid = (await owner.get('/supermarket/e-receipts/receipts?status=invalid')).body
      .data as { id: string }[];
    expect(invalid).toHaveLength(1);
    const retried = await owner.post(`/supermarket/e-receipts/receipts/${invalid[0]!.id}/retry`);
    expect(retried.body.data.counts.queued).toBe(1);
  });
});

describe('phase 3 — isolation', () => {
  it('another company sees none of these customers or promotions', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get(`/supermarket/customers/${customer}`)).status).toBe(404);
    expect((await other.get('/supermarket/customers')).body.data).toEqual([]);
    expect((await other.get('/supermarket/promotions')).body.data).toEqual([]);
  });
});
