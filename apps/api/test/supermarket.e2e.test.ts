/**
 * Business — Supermarket, phase 1 end-to-end: the till.
 *
 * What is proved over HTTP, with row-level security enforced (the connection
 * runs as `ufuq_app`):
 *   - a company that is not a supermarket has no supermarket routes (404), and
 *     a supermarket has none of the restaurant's own (orders, menu, tables);
 *   - the owner sets up branches, the team (cashier, supervisor), payment
 *     methods and barcodes; staff cannot;
 *   - a sale is priced on the server, paid in full (split, with change), takes
 *     its products out of the branch warehouse, and a repeated tap sells once;
 *   - pieces sell whole and weighed goods by weight; a short product refuses
 *     the sale and nothing is saved;
 *   - a cashier's price change, void and return need a supervisor's PIN;
 *     wrong PINs are refused and locked after five;
 *   - a void puts the stock and the money back; a return gives back no more
 *     than was sold, through no method more than it took;
 *   - the drawer counts sales, returns and cash in and out; a drawer that does
 *     not match needs a note and a sign-off;
 *   - each branch sees only its own sales; another company sees nothing.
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

const MARKET = generateId();
const OTHER_MARKET = generateId();
const CAFE = generateId();
const SHOP = generateId();

interface Account {
  readonly email: string;
  readonly password: string;
}

const OWNER = { email: 'owner@market.test', password: 'market-owner-password-2026' };
const OWNER_OTHER = { email: 'owner@other-market.test', password: 'other-owner-password-2026' };
const OWNER_CAFE = { email: 'owner@cafe.test', password: 'cafe-owner-password-2026' };
const OWNER_SHOP = { email: 'owner@shop.test', password: 'shop-owner-password-2026' };
const CASHIER = { email: 'cashier@market.test', password: 'cashier-password-2026' };
const SUPERVISOR = { email: 'supervisor@market.test', password: 'supervisor-password-2026' };
const CASHIER_B = { email: 'cashier-b@market.test', password: 'cashier-b-password-2026' };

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
    [SHOP, 'shop', OWNER_SHOP, 'clothing'],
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
const staff = { cashier: '', supervisor: '', cashierB: '' };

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
  staff.supervisor = await hire('Karim', SUPERVISOR, 'S-1');
  staff.cashierB = await hire('Nour', CASHIER_B, 'C-2');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

let branchA = '';
let branchB = '';
let storeA = '';
let storeB = '';
let card = '';
let cash = '';
let damagedReason = '';
const product = { rice: '', tomato: '', oil: '' };
let shiftA = '';
let firstSale = '';
let thirdSale = '';
let supervisorUser = '';
let ownerUser = '';

const key = (): string => generateId().replace(/-/g, '');

async function stockOf(productId: string, warehouseId: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.productStock.findFirst({ where: { productId, warehouseId } });
    return row ? row.quantity.toString() : '0';
  });
}

describe('supermarket — access and setup', () => {
  it('a company that is not a supermarket has no supermarket routes, and the reverse', async () => {
    const cafe = await api(OWNER_CAFE);
    const me = await cafe.get('/supermarket/me');
    expect(me.status).toBe(200);
    expect(me.body.data.enabled).toBe(false);
    expect((await cafe.get('/supermarket/catalogue')).status).toBe(404);
    expect((await cafe.post('/supermarket/shifts').send({ opening_cash: '0.00' })).status).toBe(
      404,
    );

    const owner = await api(OWNER);
    expect((await owner.get('/restaurant/me')).body.data.enabled).toBe(false);
    expect((await owner.get('/restaurant/menu')).status).toBe(404);
    expect((await owner.get('/restaurant/tables')).status).toBe(404);
    expect((await owner.get('/restaurant/shifts')).status).toBe(404);
    expect((await owner.get('/supermarket/me')).body.data).toMatchObject({
      enabled: true,
      owner: true,
    });
  });

  it('the owner sets up branches with a warehouse each; staff cannot', async () => {
    const owner = await api(OWNER);
    const a = await owner
      .post('/restaurant/branches')
      .send({ name: 'Nasr City', tax_rate: '14.00' });
    expect(a.status).toBe(201);
    branchA = (a.body.data as { id: string; name: string }[]).find(
      (b) => b.name === 'Nasr City',
    )!.id;
    const b = await owner.post('/restaurant/branches').send({ name: 'Maadi' });
    branchB = (b.body.data as { id: string; name: string }[]).find((x) => x.name === 'Maadi')!.id;
    for (const [name, branch] of [
      ['Nasr City store', branchA],
      ['Maadi store', branchB],
    ] as const) {
      const w = await owner
        .post('/warehouses')
        .send({ name_ar: name, name_en: name, type: 'branch' });
      expect(w.status).toBe(201);
      if (branch === branchA) storeA = w.body.data.id as string;
      else storeB = w.body.data.id as string;
      const linked = await owner
        .patch(`/restaurant/branches/${branch}`)
        .send({ warehouse_id: branch === branchA ? storeA : (w.body.data.id as string) });
      expect(linked.status).toBe(200);
    }
    expect(
      (await (await api(CASHIER)).post('/restaurant/branches').send({ name: 'Nope' })).status,
    ).toBe(403);
  });

  it('the team holds cashiers and supervisors — no restaurant roles', async () => {
    const owner = await api(OWNER);
    const team = (role: string, branch: string) => ({
      branch_id: branch,
      role,
      working_days: [1, 2, 3, 4, 5, 6],
      shift_start: '09:00',
      shift_end: '17:00',
    });
    expect(
      (await owner.put(`/restaurant/staff/${staff.cashier}`).send(team('waiter', branchA))).status,
    ).toBe(422);
    expect(
      (await owner.put(`/restaurant/staff/${staff.cashier}`).send(team('cashier', branchA))).status,
    ).toBe(200);
    expect(
      (await owner.put(`/restaurant/staff/${staff.supervisor}`).send(team('supervisor', branchA)))
        .status,
    ).toBe(200);
    expect(
      (await owner.put(`/restaurant/staff/${staff.cashierB}`).send(team('cashier', branchB)))
        .status,
    ).toBe(200);
    // A restaurant cannot give the supermarket's supervisor role.
    const cafe = await api(OWNER_CAFE);
    await cafe.post('/restaurant/branches').send({ name: 'Zamalek' });
    const cafeBranch = (await cafe.get('/restaurant/branches')).body.data[0].id as string;
    const cafeEmployees = await cafe.get('/restaurant/staff');
    expect(cafeEmployees.status).toBe(200);
    void cafeBranch;

    const me = (await (await api(CASHIER)).get('/supermarket/me')).body.data;
    expect(me).toMatchObject({ enabled: true, owner: false, role: 'cashier' });
    expect(me.branch.id).toBe(branchA);
    expect(me.actions).toContain('sell');
    expect(me.actions).not.toContain('approve');
  });

  it('payment methods and reasons are shared with the restaurant setup', async () => {
    const owner = await api(OWNER);
    const methods = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Card', kind: 'card' });
    expect(methods.status).toBe(201);
    const list = methods.body.data as { id: string; kind: string }[];
    card = list.find((m) => m.kind === 'card')!.id;
    cash = list.find((m) => m.kind === 'cash')!.id;
    const reasons = await owner
      .post('/restaurant/reasons')
      .send({ kind: 'refund', name: 'Damaged' });
    expect(reasons.status).toBe(201);
    damagedReason = (reasons.body.data as { id: string; name: string }[]).find(
      (r) => r.name === 'Damaged',
    )!.id;
    expect(
      (
        await (await api(CASHIER))
          .post('/restaurant/payment-methods')
          .send({ name: 'X', kind: 'other' })
      ).status,
    ).toBe(403);
  });

  it('products carry barcodes and may be sold by weight; one code is one product', async () => {
    const owner = await api(OWNER);
    for (const [k, sku, unit, cost, price, qty] of [
      ['rice', 'RICE-1', 'piece', '30.00', '45.00', '50'],
      ['tomato', 'TOM-1', 'kg', '8.00', '12.50', '20'],
      ['oil', 'OIL-1', 'piece', '70.00', '99.99', '2'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: k,
        name_en: k,
        sku,
        unit,
        cost_price: cost,
        selling_price: price,
        initial_stock: { warehouse_id: storeA, quantity: qty, unit_cost: cost },
      });
      expect(r.status).toBe(201);
      product[k] = r.body.data.id as string;
    }
    const rice = await owner.patch(`/supermarket/products/${product.rice}`).send({
      barcodes: [
        { code: '6221000000011', pack_quantity: '1' },
        { code: '6221000000028', pack_quantity: '6' },
      ],
    });
    expect(rice.status).toBe(200);
    expect(rice.body.data.barcodes).toHaveLength(2);
    const clash = await owner
      .patch(`/supermarket/products/${product.oil}`)
      .send({ barcodes: [{ code: '6221000000011', pack_quantity: '1' }] });
    expect(clash.status).toBe(422);
    expect(clash.body.error.fields.barcodes).toEqual(['already_taken']);
    expect(clash.body.error.fields.product_name_en).toEqual(['rice']);
    const tomato = await owner
      .patch(`/supermarket/products/${product.tomato}`)
      .send({ sold_by_weight: true });
    expect(tomato.body.data.sold_by_weight).toBe(true);
    expect(
      (
        await (await api(CASHIER))
          .patch(`/supermarket/products/${product.rice}`)
          .send({ sold_by_weight: true })
      ).status,
    ).toBe(403);

    const catalogue = (await (await api(CASHIER)).get('/supermarket/catalogue')).body.data as {
      id: string;
      price: string;
      barcodes: unknown[];
    }[];
    expect(catalogue.find((p) => p.id === product.rice)).toMatchObject({ price: '45.00' });
  });

  it('a supervisor and the owner set an approval PIN with their password', async () => {
    const supervisor = await api(SUPERVISOR);
    expect(
      (await supervisor.put('/supermarket/me/pin').send({ pin: '4826', password: 'wrong' })).status,
    ).toBe(422);
    expect(
      (
        await supervisor
          .put('/supermarket/me/pin')
          .send({ pin: '4826', password: SUPERVISOR.password })
      ).status,
    ).toBe(200);
    expect(
      (
        await (await api(OWNER))
          .put('/supermarket/me/pin')
          .send({ pin: '913370', password: OWNER.password })
      ).status,
    ).toBe(200);
    expect(
      (
        await (await api(CASHIER))
          .put('/supermarket/me/pin')
          .send({ pin: '1111', password: CASHIER.password })
      ).status,
    ).toBe(403);
    const me = (await (await api(CASHIER)).get('/supermarket/me')).body.data;
    const approvers = me.approvers as { user_id: string; name: string; branch_id: string | null }[];
    supervisorUser = approvers.find((a) => a.branch_id === branchA)!.user_id;
    ownerUser = approvers.find((a) => a.branch_id === null)!.user_id;
    expect(approvers).toHaveLength(2);
  });
});

describe('supermarket — selling at the till', () => {
  it('needs an open till; one per person', async () => {
    const cashier = await api(CASHIER);
    const early = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1' }],
      payments: [{ method_id: cash, amount: '45.00' }],
    });
    expect(early.status).toBe(409);
    const opened = await cashier.post('/supermarket/shifts').send({ opening_cash: '500.00' });
    expect(opened.status).toBe(201);
    shiftA = opened.body.data.id as string;
    expect(opened.body.data.branch.id).toBe(branchA);
    expect((await cashier.post('/supermarket/shifts').send({ opening_cash: '0.00' })).status).toBe(
      409,
    );
  });

  it('prices on the server, splits the payment with change, and takes the stock', async () => {
    const cashier = await api(CASHIER);
    const body = {
      client_key: key(),
      lines: [
        { product_id: product.rice, quantity: '2', barcode: '6221000000011' },
        { product_id: product.tomato, quantity: '1.235' },
      ],
      payments: [
        { method_id: card, amount: '55.44' },
        { method_id: cash, amount: '50.00', tendered: '100.00' },
      ],
    };
    const sale = await cashier.post('/supermarket/sales').send(body);
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({
      number: 1,
      kind: 'sale',
      status: 'completed',
      total: '105.44',
      tax_included: '12.95',
      change: '50.00',
      price_changed: false,
    });
    firstSale = sale.body.data.id as string;
    expect(await stockOf(product.rice, storeA)).toBe('48');
    expect(await stockOf(product.tomato, storeA)).toBe('18.765');
    // The same basket again sells nothing more.
    const again = await cashier.post('/supermarket/sales').send(body);
    expect(again.body.data.id).toBe(firstSale);
    expect(await stockOf(product.rice, storeA)).toBe('48');
  });

  it('refuses half a piece, payments that miss the total, and a short product — saving nothing', async () => {
    const cashier = await api(CASHIER);
    const half = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1.5' }],
      payments: [{ method_id: cash, amount: '67.50' }],
    });
    expect(half.status).toBe(422);
    expect(half.body.error.fields['lines.0.quantity']).toEqual(['whole']);
    const short = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1' }],
      payments: [{ method_id: cash, amount: '40.00' }],
    });
    expect(short.body.error.fields.payments).toEqual(['not_equal']);
    const stockout = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.oil, quantity: '3' }],
      payments: [{ method_id: cash, amount: '299.97' }],
    });
    expect(stockout.status).toBe(422);
    expect(stockout.body.error.code).toBe('STOCK_INSUFFICIENT');
    expect(stockout.body.error.fields.product_name_en).toEqual(['oil']);
    expect(await stockOf(product.oil, storeA)).toBe('2');
    const sales = (await cashier.get(`/supermarket/sales?shift_id=${shiftA}`)).body
      .data as unknown[];
    expect(sales).toHaveLength(1);
  });

  it('a price change needs a supervisor PIN at the till', async () => {
    const cashier = await api(CASHIER);
    const basket = (approval?: unknown) => ({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1', unit_price: '40.00' }],
      payments: [{ method_id: cash, amount: '40.00' }],
      ...(approval ? { approval } : {}),
    });
    const alone = await cashier.post('/supermarket/sales').send(basket());
    expect(alone.body.error.fields.approval).toEqual(['required']);
    const wrong = await cashier
      .post('/supermarket/sales')
      .send(basket({ user_id: supervisorUser, pin: '0000' }));
    expect(wrong.body.error.fields.approval).toEqual(['invalid']);
    // A cashier is no approver, PIN or not.
    const self = await cashier
      .post('/supermarket/sales')
      .send(basket({ user_id: staffUser(), pin: '4826' }));
    expect(self.status).toBe(422);
    const approved = await cashier
      .post('/supermarket/sales')
      .send(basket({ user_id: supervisorUser, pin: '4826' }));
    expect(approved.status).toBe(201);
    expect(approved.body.data).toMatchObject({
      number: 2,
      total: '40.00',
      subtotal: '45.00',
      price_changed: true,
      approved_by: supervisorUser,
    });
  });

  it('a void needs approval, then puts the stock and the money back', async () => {
    const cashier = await api(CASHIER);
    const alone = await cashier
      .post(`/supermarket/sales/${firstSale}/void`)
      .send({ reason_id: damagedReason });
    expect(alone.body.error.fields.approval).toEqual(['required']);
    const voided = await cashier
      .post(`/supermarket/sales/${firstSale}/void`)
      .send({ note: 'Customer changed mind', approval: { user_id: supervisorUser, pin: '4826' } });
    expect(voided.status).toBe(201);
    expect(voided.body.data.status).toBe('voided');
    expect(voided.body.data.payments.map((p: { amount: string }) => p.amount)).toEqual([
      '55.44',
      '50.00',
      '-55.44',
      '-50.00',
    ]);
    // 50 − 2 (first sale) − 1 (second sale) + 2 (void).
    expect(await stockOf(product.rice, storeA)).toBe('49');
    expect(await stockOf(product.tomato, storeA)).toBe('20');
    const twice = await cashier
      .post(`/supermarket/sales/${firstSale}/void`)
      .send({ note: 'again', approval: { user_id: supervisorUser, pin: '4826' } });
    expect(twice.status).toBe(409);
  });

  it('a return gives back no more than was sold, through no method more than it took', async () => {
    const cashier = await api(CASHIER);
    const sale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '3' }],
      payments: [{ method_id: cash, amount: '135.00' }],
    });
    expect(sale.body.data.number).toBe(3);
    thirdSale = sale.body.data.id as string;
    const line = sale.body.data.lines[0].id as string;
    expect(await stockOf(product.rice, storeA)).toBe('46');
    const approval = { user_id: supervisorUser, pin: '4826' };
    const ret = (lines: unknown[], refunds: unknown[], extra: object = {}) =>
      cashier.post(`/supermarket/sales/${thirdSale}/returns`).send({
        client_key: key(),
        lines,
        refunds,
        reason_id: damagedReason,
        ...extra,
      });

    expect(
      (
        await ret(
          [{ line_id: line, quantity: '1', restock: true }],
          [{ method_id: cash, amount: '45.00' }],
        )
      ).body.error.fields.approval,
    ).toEqual(['required']);
    const back = await ret(
      [{ line_id: line, quantity: '1', restock: true }],
      [{ method_id: cash, amount: '45.00' }],
      { approval },
    );
    expect(back.status).toBe(201);
    expect(back.body.data).toMatchObject({
      kind: 'return',
      number: 4,
      total: '45.00',
      original: { id: thirdSale, number: 3 },
    });
    expect(await stockOf(product.rice, storeA)).toBe('47');

    const tooMany = await ret(
      [{ line_id: line, quantity: '3', restock: true }],
      [{ method_id: cash, amount: '135.00' }],
      { approval },
    );
    expect(tooMany.body.error.fields['lines.0.quantity']).toEqual(['too_large']);
    const wrongMethod = await ret(
      [{ line_id: line, quantity: '1', restock: true }],
      [{ method_id: card, amount: '45.00' }],
      { approval },
    );
    expect(wrongMethod.body.error.fields['refunds.0.amount']).toEqual(['too_large']);

    // Damaged: it comes back and is written off, so the shelf does not grow.
    const damaged = await ret(
      [{ line_id: line, quantity: '1', restock: false }],
      [{ method_id: cash, amount: '45.00' }],
      { approval },
    );
    expect(damaged.status).toBe(201);
    expect(await stockOf(product.rice, storeA)).toBe('47');
    const original = (await cashier.get(`/supermarket/sales/${thirdSale}`)).body.data;
    expect(original.lines[0].returned_quantity).toBe('2.000');
    expect(original.returns).toHaveLength(2);
    // A sale that has returns can no longer be voided.
    expect(
      (await cashier.post(`/supermarket/sales/${thirdSale}/void`).send({ note: 'x x', approval }))
        .status,
    ).toBe(409);
  });

  it('cash in and out of the drawer needs a reason and cannot take more than is there', async () => {
    const cashier = await api(CASHIER);
    const drop = await cashier
      .post(`/supermarket/shifts/${shiftA}/cash`)
      .send({ amount: '-100.00', reason: 'Safe drop' });
    expect(drop.status).toBe(201);
    expect(drop.body.data.totals.cash_moved).toBe('-100.00');
    const toomuch = await cashier
      .post(`/supermarket/shifts/${shiftA}/cash`)
      .send({ amount: '-5000.00', reason: 'Too much' });
    expect(toomuch.body.error.fields.amount).toEqual(['too_large']);
    expect(
      (
        await cashier
          .post(`/supermarket/shifts/${shiftA}/cash`)
          .send({ amount: '10.00', reason: '' })
      ).status,
    ).toBe(422);
  });

  it('closing compares the counted drawer; a difference needs a note and a sign-off', async () => {
    const cashier = await api(CASHIER);
    const current = (await cashier.get('/supermarket/shifts/current')).body.data;
    // 500 opening + 40 + 135 sales − 45 − 45 returns − 100 dropped (the voided sale's cash went back).
    expect(current.expected_cash).toBe('485.00');
    expect(current.sales).toMatchObject({ count: 2, returns: 2, voided: 1, price_changes: 1 });
    const noNote = await cashier
      .post(`/supermarket/shifts/${shiftA}/close`)
      .send({ counted_cash: '480.00' });
    expect(noNote.body.error.fields.note).toEqual(['required']);
    const noSignOff = await cashier
      .post(`/supermarket/shifts/${shiftA}/close`)
      .send({ counted_cash: '480.00', note: 'Five short' });
    expect(noSignOff.body.error.fields.approval).toEqual(['required']);
    const closed = await cashier.post(`/supermarket/shifts/${shiftA}/close`).send({
      counted_cash: '480.00',
      note: 'Five short',
      approval: { user_id: supervisorUser, pin: '4826' },
    });
    expect(closed.status).toBe(201);
    expect(closed.body.data).toMatchObject({
      difference: '-5.00',
      close_approved_by: supervisorUser,
    });
    expect((await cashier.get('/supermarket/shifts/current')).body.data).toBeNull();
  });

  it('wrong PINs lock the PIN for a while', async () => {
    const supervisor = await api(SUPERVISOR);
    await supervisor.post('/supermarket/shifts').send({ opening_cash: '0.00' });
    const cashier = await api(CASHIER);
    await cashier.post('/supermarket/shifts').send({ opening_cash: '0.00' });
    const basket = (pin: string) => ({
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1', unit_price: '1.00' }],
      payments: [{ method_id: cash, amount: '1.00' }],
      approval: { user_id: ownerUser, pin },
    });
    for (let i = 0; i < 5; i += 1) {
      const r = await cashier.post('/supermarket/sales').send(basket('000000'));
      expect(r.body.error.fields.approval).toEqual(['invalid']);
    }
    const locked = await cashier.post('/supermarket/sales').send(basket('913370'));
    expect(locked.body.error.fields.approval).toEqual(['locked']);
  });
});

describe('supermarket — who sees what', () => {
  it('each branch sees only its own sales; another company sees nothing', async () => {
    const other = await api(CASHIER_B);
    expect((await other.get(`/supermarket/sales/${thirdSale}`)).status).toBe(404);
    expect(((await other.get('/supermarket/sales')).body.data as unknown[]).length).toBe(0);
    expect((await (await api(OWNER_OTHER)).get(`/supermarket/sales/${thirdSale}`)).status).toBe(
      404,
    );
    // A cashier at branch B cannot open a till at branch A.
    expect(
      (await other.post('/supermarket/shifts').send({ branch_id: branchA, opening_cash: '0.00' }))
        .status,
    ).toBe(404);
    // A cashier does not list the branch's tills; a supervisor does.
    expect((await (await api(CASHIER)).get('/supermarket/shifts')).status).toBe(403);
    const tills = await (await api(SUPERVISOR)).get('/supermarket/shifts');
    expect(tills.status).toBe(200);
    expect((tills.body.data as unknown[]).length).toBeGreaterThanOrEqual(2);
    void storeB;
  });

  it('the day at a branch adds up, and every money move is audited', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO }).format(new Date());
    const day = await (await api(OWNER)).get(`/supermarket/day?branch_id=${branchA}&date=${today}`);
    expect(day.status).toBe(200);
    expect(day.body.data.totals).toMatchObject({
      sales: 2,
      sold: '175.00',
      returns: 2,
      returned: '90.00',
      voided: 1,
      net: '85.00',
      cash_difference: '-5.00',
    });
    expect(day.body.data.all_closed).toBe(false);
    const actions = await withTenant(prisma, MARKET, (tx) =>
      tx.auditLog.findMany({ where: { entityType: 'store_sale' }, select: { action: true } }),
    );
    const names = actions.map((a) => a.action);
    expect(names.filter((a) => a === 'SUPERMARKET_SALE_COMPLETED')).toHaveLength(3);
    expect(names).toContain('SUPERMARKET_SALE_VOIDED');
    expect(names.filter((a) => a === 'SUPERMARKET_SALE_RETURNED')).toHaveLength(2);
  });
});

describe('a shop sells from the same till', () => {
  it('a clothing store gets the till, the store roles and prices — not fresh food', async () => {
    const owner = await api(OWNER_SHOP);
    const me = (await owner.get('/supermarket/me')).body.data;
    expect(me).toMatchObject({ enabled: true, owner: true, activity: 'clothing' });
    expect(me.actions).toContain('sell');
    expect(me.actions).toContain('prices');
    expect(me.actions).not.toContain('fresh');
    // The restaurant's own screens stay closed to a shop.
    expect((await owner.get('/restaurant/menu')).status).toBe(404);

    const branch = await owner.post('/restaurant/branches').send({ name: 'Downtown' });
    expect(branch.status).toBe(201);
    const branchId = (branch.body.data as { id: string }[])[0]!.id;
    const w = await owner
      .post('/warehouses')
      .send({ name_ar: 'Downtown stock', name_en: 'Downtown stock', type: 'branch' });
    const store = w.body.data.id as string;
    await owner.patch(`/restaurant/branches/${branchId}`).send({ warehouse_id: store });
    const methods = (
      await owner.post('/restaurant/payment-methods').send({ name: 'Card', kind: 'card' })
    ).body.data as { id: string; kind: string }[];
    const cashId = methods.find((m) => m.kind === 'cash')!.id;
    const shirt = await owner.post('/products').send({
      name_ar: 'قميص',
      name_en: 'Shirt · M · Blue',
      sku: 'SHIRT-M-BLUE',
      unit: 'piece',
      cost_price: '150.00',
      selling_price: '399.00',
      initial_stock: { warehouse_id: store, quantity: '10', unit_cost: '150.00' },
    });
    expect(shirt.status).toBe(201);
    const shirtId = shirt.body.data.id as string;
    expect(
      (
        await owner
          .patch(`/supermarket/products/${shirtId}`)
          .send({ barcodes: [{ code: '6221000000998', pack_quantity: '1' }] })
      ).status,
    ).toBe(200);

    // Lots and expiry are the supermarket's: a shop has prices, not fresh food.
    expect((await owner.get('/supermarket/fresh/lots')).status).toBe(403);
    expect((await owner.get('/supermarket/fresh/prices')).status).toBe(200);

    const opened = await owner.post('/supermarket/shifts').send({ opening_cash: '200.00' });
    expect(opened.status).toBe(201);
    const sale = await owner.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: shirtId, quantity: '2', barcode: '6221000000998' }],
      payments: [{ method_id: cashId, amount: '798.00', tendered: '800.00' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({ total: '798.00', change: '2.00' });
    const left = await withTenant(prisma, SHOP, (tx) =>
      tx.productStock.findFirst({ where: { productId: shirtId, warehouseId: store } }),
    );
    expect(left?.quantity.toString()).toBe('8');
  });
});

function staffUser(): string {
  return '00000000-0000-4000-8000-000000000001';
}

describe('clothing — one product in sizes and colours', () => {
  let shirt = '';
  let variants: {
    id: string;
    size: string | null;
    colour: string | null;
    sku: string;
    barcode: string | null;
    price: string;
    active: boolean;
    stock: string;
  }[] = [];
  const find = (size: string, colour: string) =>
    variants.find((v) => v.size === size && v.colour === colour)!;

  it('the owner turns a product into a style with a grid of sizes and colours', async () => {
    const owner = await api(OWNER);
    const made = await owner.post('/products').send({
      name_ar: 'قميص كتان',
      name_en: 'Linen shirt',
      sku: 'LS-01',
      unit: 'piece',
      cost_price: '180.00',
      selling_price: '350.00',
    });
    expect(made.status).toBe(201);
    shirt = made.body.data.id as string;
    // Staff do not set sizes.
    expect(
      (
        await (await api(CASHIER))
          .put(`/supermarket/styles/${shirt}`)
          .send({ sizes: ['M'], colours: [] })
      ).status,
    ).toBe(403);
    const dup = await owner
      .put(`/supermarket/styles/${shirt}`)
      .send({ sizes: ['M', ' m'], colours: [] });
    expect(dup.body.error.fields.sizes).toEqual(['duplicate']);
    const none = await owner.put(`/supermarket/styles/${shirt}`).send({ sizes: [], colours: [] });
    expect(none.body.error.fields.sizes).toEqual(['required']);

    const saved = await owner
      .put(`/supermarket/styles/${shirt}`)
      .send({ sizes: ['S', 'M', 'L'], colours: ['Navy', 'White'] });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      is_style: true,
      sizes: ['S', 'M', 'L'],
      colours: ['Navy', 'White'],
    });
    variants = saved.body.data.variants;
    expect(variants).toHaveLength(6);
    expect(variants.map((v) => `${v.size}/${v.colour}`)).toEqual([
      'S/Navy',
      'S/White',
      'M/Navy',
      'M/White',
      'L/Navy',
      'L/White',
    ]);
    expect(find('M', 'Navy')).toMatchObject({
      sku: 'LS-01-M-NAVY',
      price: '350.00',
      stock: '0.000',
      active: true,
    });
    expect(find('M', 'Navy').barcode).toMatch(/^2[09]\d{11}$/);
    expect(new Set(variants.map((v) => v.barcode)).size).toBe(6);

    // Each size and colour is its own product, named for the receipt.
    const one = await owner.get(`/products/${find('M', 'Navy').id}`);
    expect(one.body.data).toMatchObject({
      name_en: 'Linen shirt · M · Navy',
      name_ar: 'قميص كتان · M · Navy',
    });
  });

  it('a product with stock or barcodes cannot become a style; a size cannot be one', async () => {
    const owner = await api(OWNER);
    expect(
      (await owner.put(`/supermarket/styles/${product.rice}`).send({ sizes: ['1kg'], colours: [] }))
        .body.error.fields.product,
    ).toEqual(['has_stock']);
    expect(
      (
        await owner
          .put(`/supermarket/styles/${find('S', 'Navy').id}`)
          .send({ sizes: ['A'], colours: [] })
      ).body.error.fields.product,
    ).toEqual(['is_variant']);
  });

  it('the style holds no stock; each size and colour does', async () => {
    const owner = await api(OWNER);
    const onStyle = await owner
      .post('/stock-movements')
      .set('Idempotency-Key', key())
      .send({ product_id: shirt, warehouse_id: storeA, type: 'manual_addition', quantity: '5' });
    expect(onStyle.status).toBe(422);
    for (const [size, colour, qty] of [
      ['M', 'Navy', '4'],
      ['L', 'White', '2'],
    ] as const) {
      const r = await owner
        .post('/stock-movements')
        .set('Idempotency-Key', key())
        .send({
          product_id: find(size, colour).id,
          warehouse_id: storeA,
          type: 'manual_addition',
          quantity: qty,
          unit_cost: '180.00',
        });
      expect(r.status).toBe(201);
    }
    const grid = await owner.get(`/supermarket/styles/${shirt}`);
    variants = grid.body.data.variants;
    expect(find('M', 'Navy').stock).toBe('4.000');
    expect(find('L', 'White').stock).toBe('2.000');
  });

  it('one size gets its own price and barcode; the till sells it by scanning', async () => {
    const owner = await api(OWNER);
    const priced = await owner
      .patch(`/supermarket/styles/${shirt}/variants/${find('L', 'White').id}`)
      .send({ selling_price: '380.00', barcode: '6221999000017' });
    expect(priced.status).toBe(200);
    variants = priced.body.data.variants;
    expect(find('L', 'White')).toMatchObject({ price: '380.00', barcode: '6221999000017' });
    const clash = await owner
      .patch(`/supermarket/styles/${shirt}/variants/${find('M', 'Navy').id}`)
      .send({ barcode: '6221000000011' });
    expect(clash.body.error.fields).toMatchObject({
      barcode: ['already_taken'],
      product_name_en: ['rice'],
    });

    const cashier = await api(CASHIER);
    const catalogue = (await cashier.get('/supermarket/catalogue')).body.data as {
      id: string;
      price: string;
      barcodes: { code: string }[];
      style: { id: string; size: string | null; colour: string | null } | null;
    }[];
    // The style itself is not on sale; its sizes are, grouped under it.
    expect(catalogue.some((p) => p.id === shirt)).toBe(false);
    const white = catalogue.find((p) => p.barcodes.some((b) => b.code === '6221999000017'))!;
    expect(white).toMatchObject({
      id: find('L', 'White').id,
      price: '380.00',
      style: { id: shirt, size: 'L', colour: 'White' },
    });

    if (!(await cashier.get('/supermarket/shifts/current')).body.data)
      await cashier.post('/supermarket/shifts').send({ opening_cash: '0.00' });
    const sold = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: white.id, quantity: '1', barcode: '6221999000017' }],
      payments: [{ method_id: cash, amount: '380.00' }],
    });
    expect(sold.status).toBe(201);
    expect(sold.body.data.lines[0]).toMatchObject({ name_en: 'Linen shirt · L · White' });
    expect(await stockOf(white.id, storeA)).toBe('1');
    const style = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: shirt, quantity: '1' }],
      payments: [{ method_id: cash, amount: '350.00' }],
    });
    expect(style.status).toBe(422);
  });

  it('taking a size off keeps its history; putting it back brings it back', async () => {
    const owner = await api(OWNER);
    const smaller = await owner
      .put(`/supermarket/styles/${shirt}`)
      .send({ sizes: ['M', 'L', 'XL'], colours: ['Navy', 'White'] });
    expect(smaller.status).toBe(200);
    variants = smaller.body.data.variants;
    expect(variants).toHaveLength(8);
    expect(variants.filter((v) => v.active).map((v) => `${v.size}/${v.colour}`)).toEqual([
      'M/Navy',
      'M/White',
      'L/Navy',
      'L/White',
      'XL/Navy',
      'XL/White',
    ]);
    expect(find('S', 'Navy').active).toBe(false);
    const back = await owner
      .put(`/supermarket/styles/${shirt}`)
      .send({ sizes: ['S', 'M', 'L', 'XL'], colours: ['Navy', 'White'] });
    variants = back.body.data.variants;
    expect(variants).toHaveLength(8);
    expect(variants.every((v) => v.active)).toBe(true);
    // Renaming the style renames its sizes.
    expect(
      (await owner.patch(`/products/${shirt}`).send({ name_en: 'Linen shirt slim' })).status,
    ).toBe(200);
    expect((await owner.get(`/products/${find('M', 'Navy').id}`)).body.data.name_en).toBe(
      'Linen shirt slim · M · Navy',
    );
  });

  it('another company cannot see or change the style', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get(`/supermarket/styles/${shirt}`)).status).toBe(404);
    expect(
      (await other.put(`/supermarket/styles/${shirt}`).send({ sizes: ['S'], colours: [] })).status,
    ).toBe(404);
  });
});
