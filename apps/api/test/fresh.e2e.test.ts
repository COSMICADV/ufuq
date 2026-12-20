/**
 * Business — Supermarket, phase 2b end-to-end: fresh food.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - the owner sets the scale-label prefix and the expiry warning; a scale
 *     code is for a weighed product and one product only;
 *   - a delivery with an expiry date becomes a lot; a sale takes stock in no
 *     lot first, then the lots first expiry first; a void and a return put
 *     back into the lots the sale took from;
 *   - lots near expiry are listed for the branch; a markdown is the price
 *     the till charges until it ends; a write-off leaves stock and the lot;
 *   - a buyer sets branch prices and schedules changes; a supervisor cannot;
 *     shelf labels list the day's changes first;
 *   - a scale label charges its price; one printed at another price needs a
 *     supervisor;
 *   - another company sees nothing; every step is audited.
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
let supplier = '';
let cash = '';
let supervisorUser = '';
const product = { yogurt: '', cheese: '', bread: '' };
const lot = { soon: '', later: '' };
let sale1 = '';
let sale2 = '';

const key = (): string => generateId().replace(/-/g, '');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO }).format(new Date());
const plusDays = (n: number): string =>
  new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function ean13(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return `${twelve}${String((10 - (sum % 10)) % 10)}`;
}

async function stockOf(productId: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.productStock.findFirst({ where: { productId, warehouseId: storeA } });
    return row ? row.quantity.toString() : '0';
  });
}

async function remainingOf(id: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.stockLot.findFirst({ where: { id } });
    return row ? row.remaining.toString() : '';
  });
}

describe('fresh — setup', () => {
  it('sets up a branch with its warehouse, products, a supplier and the team', async () => {
    const owner = await api(OWNER);
    const w = await owner
      .post('/warehouses')
      .send({ name_ar: 'Nasr City store', name_en: 'Nasr City store', type: 'branch' });
    storeA = w.body.data.id as string;
    const b = await owner.post('/restaurant/branches').send({ name: 'Nasr City' });
    branchA = (b.body.data as { id: string; name: string }[]).find(
      (x) => x.name === 'Nasr City',
    )!.id;
    await owner.patch(`/restaurant/branches/${branchA}`).send({ warehouse_id: storeA });
    supplier = (await owner.post('/suppliers').send({ name: 'Delta Dairy' })).body.data
      .id as string;
    for (const [k, sku, unit, cost, price, qty] of [
      ['yogurt', 'YOG-1', 'piece', '6.00', '10.00', '5'],
      ['cheese', 'CHS-1', 'kg', '120.00', '200.00', '2'],
      ['bread', 'BRD-1', 'piece', '3.00', '5.00', '50'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: k,
        name_en: k,
        sku,
        unit,
        cost_price: cost,
        selling_price: price,
        supplier_id: supplier,
        initial_stock: { warehouse_id: storeA, quantity: qty, unit_cost: cost },
      });
      expect(r.status).toBe(201);
      product[k] = r.body.data.id as string;
    }
    for (const [id, role] of [
      [staff.cashier, 'cashier'],
      [staff.supervisor, 'supervisor'],
      [staff.buyer, 'buyer'],
    ] as const) {
      const r = await owner
        .put(`/restaurant/staff/${id}`)
        .send({ branch_id: branchA, role, working_days: [1, 2, 3, 4, 5] });
      expect(r.status).toBe(200);
    }
    const methods = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Card', kind: 'card' });
    cash = (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'cash')!.id;
    const supervisor = await api(SUPERVISOR);
    const pin = await supervisor
      .put('/supermarket/me/pin')
      .send({ pin: '4826', password: SUPERVISOR.password });
    expect(pin.status).toBe(200);
    supervisorUser = (await supervisor.get('/supermarket/me')).body.data.user_id as string;
  });

  it('the owner sets the scale prefix and expiry warning; staff cannot', async () => {
    expect(
      (await (await api(CASHIER)).patch('/supermarket/fresh/settings').send({ scale_prefix: '22' }))
        .status,
    ).toBe(403);
    const owner = await api(OWNER);
    expect(
      (await owner.patch('/supermarket/fresh/settings').send({ scale_prefix: '19' })).status,
    ).toBe(422);
    const set = await owner
      .patch('/supermarket/fresh/settings')
      .send({ scale_prefix: '22', expiry_warning_days: 3 });
    expect(set.body.data).toEqual({ scale_prefix: '22', expiry_warning_days: 3 });
    const me = (await (await api(CASHIER)).get('/supermarket/me')).body.data;
    expect(me).toMatchObject({ scale_prefix: '22', expiry_warning_days: 3 });
    expect(me.actions).not.toContain('fresh');
    const sup = (await (await api(SUPERVISOR)).get('/supermarket/me')).body.data;
    expect(sup.actions).toContain('fresh');
    expect(sup.actions).not.toContain('prices');
  });

  it('a scale code is for a weighed product, and for one product only', async () => {
    const owner = await api(OWNER);
    const piece = await owner
      .patch(`/supermarket/products/${product.yogurt}`)
      .send({ scale_code: '00041' });
    expect(piece.body.error.fields.scale_code).toEqual(['not_weighed']);
    const cheese = await owner
      .patch(`/supermarket/products/${product.cheese}`)
      .send({ sold_by_weight: true, scale_code: '00042' });
    expect(cheese.body.data).toMatchObject({ sold_by_weight: true, scale_code: '00042' });
    await owner.patch(`/supermarket/products/${product.bread}`).send({ sold_by_weight: true });
    const clash = await owner
      .patch(`/supermarket/products/${product.bread}`)
      .send({ scale_code: '00042' });
    expect(clash.body.error.fields).toMatchObject({
      scale_code: ['already_taken'],
      product_name_en: ['cheese'],
    });
    await owner.patch(`/supermarket/products/${product.bread}`).send({ sold_by_weight: false });
  });
});

describe('fresh — lots, first expiry first out', () => {
  it('a delivery with an expiry date becomes a lot', async () => {
    const owner = await api(OWNER);
    const order = await owner.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeA,
      lines: [{ product_id: product.yogurt, quantity: '20' }],
      submit: true,
    });
    expect(order.body.data.status).toBe('approved');
    const line = order.body.data.lines[0].id as string;
    for (const expiry of [plusDays(10), plusDays(1)]) {
      const r = await owner
        .post(`/supermarket/purchasing/orders/${order.body.data.id as string}/receipts`)
        .send({
          client_key: key(),
          lines: [{ line_id: line, quantity: '10', lot_code: `L-${expiry}`, expiry_date: expiry }],
        });
      expect(r.status).toBe(201);
    }
    const lots = await withTenant(prisma, MARKET, (tx) =>
      tx.stockLot.findMany({
        where: { productId: product.yogurt },
        orderBy: { expiryDate: 'asc' },
      }),
    );
    expect(lots.map((l) => l.remaining.toString())).toEqual(['10', '10']);
    lot.soon = lots[0]!.id;
    lot.later = lots[1]!.id;
    expect(await stockOf(product.yogurt)).toBe('25');
  });

  it('a sale takes stock in no lot first, then the first expiry; a void puts it back', async () => {
    const cashier = await api(CASHIER);
    expect(
      (await cashier.post('/supermarket/shifts').send({ opening_cash: '100.00' })).status,
    ).toBe(201);
    const sale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.yogurt, quantity: '7' }],
      payments: [{ method_id: cash, amount: '70.00' }],
    });
    expect(sale.status).toBe(201);
    sale1 = sale.body.data.id as string;
    expect(await remainingOf(lot.soon)).toBe('8');
    expect(await remainingOf(lot.later)).toBe('10');
    const voided = await cashier
      .post(`/supermarket/sales/${sale1}/void`)
      .send({ note: 'wrong basket', approval: { user_id: supervisorUser, pin: '4826' } });
    expect(voided.status).toBe(201);
    expect(await remainingOf(lot.soon)).toBe('10');
    expect(await stockOf(product.yogurt)).toBe('25');
  });

  it('a return to the shelf goes back into the lot it came from', async () => {
    const cashier = await api(CASHIER);
    const sale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.yogurt, quantity: '12' }],
      payments: [{ method_id: cash, amount: '120.00' }],
    });
    sale2 = sale.body.data.id as string;
    // 5 in no lot, then 7 from the lot expiring first.
    expect(await remainingOf(lot.soon)).toBe('3');
    const back = await cashier.post(`/supermarket/sales/${sale2}/returns`).send({
      client_key: key(),
      lines: [{ line_id: sale.body.data.lines[0].id as string, quantity: '4', restock: true }],
      refunds: [{ method_id: cash, amount: '40.00' }],
      note: 'Bought too many',
      approval: { user_id: supervisorUser, pin: '4826' },
    });
    expect(back.status).toBe(201);
    expect(await remainingOf(lot.soon)).toBe('7');
    expect(await remainingOf(lot.later)).toBe('10');
    expect(await stockOf(product.yogurt)).toBe('17');
  });
});

describe('fresh — near expiry', () => {
  it('lists the branch lots expiring within the warning days; a cashier cannot', async () => {
    expect((await (await api(CASHIER)).get('/supermarket/fresh/lots')).status).toBe(403);
    const supervisor = await api(SUPERVISOR);
    const soon = (await supervisor.get('/supermarket/fresh/lots')).body.data as {
      id: string;
      state: string;
      days_left: number;
      price: string;
    }[];
    expect(soon.map((l) => l.id)).toEqual([lot.soon]);
    expect(soon[0]).toMatchObject({ state: 'soon', days_left: 1, price: '10.00' });
    const all = (await supervisor.get('/supermarket/fresh/lots?show=all')).body.data as unknown[];
    expect(all).toHaveLength(2);
  });

  it('a markdown is what the till charges; a new one replaces it', async () => {
    const supervisor = await api(SUPERVISOR);
    expect(
      (await supervisor.post(`/supermarket/fresh/lots/${lot.soon}/markdown`).send({ percent: 33 }))
        .status,
    ).toBe(422);
    await supervisor.post(`/supermarket/fresh/lots/${lot.soon}/markdown`).send({ percent: 20 });
    const md = await supervisor
      .post(`/supermarket/fresh/lots/${lot.soon}/markdown`)
      .send({ percent: 30 });
    expect(md.status).toBe(201);
    expect(md.body.data.markdown.price).toBe('7.00');
    expect(md.body.data.price).toBe('7.00');
    const active = await withTenant(prisma, MARKET, (tx) =>
      tx.storePrice.count({ where: { lotId: lot.soon, cancelledAt: null } }),
    );
    expect(active).toBe(1);
    const cashier = await api(CASHIER);
    const catalogue = (await cashier.get('/supermarket/catalogue')).body.data as {
      id: string;
      price: string;
      base_price: string;
      price_source: string;
    }[];
    expect(catalogue.find((p) => p.id === product.yogurt)).toMatchObject({
      price: '7.00',
      base_price: '10.00',
      price_source: 'markdown',
    });
    const sale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.yogurt, quantity: '2' }],
      payments: [{ method_id: cash, amount: '14.00' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({ total: '14.00', price_changed: false });
  });

  it('a write-off takes from the lot and from stock, never more than the lot holds', async () => {
    const supervisor = await api(SUPERVISOR);
    const before = await remainingOf(lot.soon);
    expect(before).toBe('5');
    const tooMany = await supervisor
      .post(`/supermarket/fresh/lots/${lot.soon}/write-off`)
      .send({ quantity: '6', reason: 'expired' });
    expect(tooMany.body.error.fields.quantity).toEqual(['too_large']);
    const off = await supervisor
      .post(`/supermarket/fresh/lots/${lot.soon}/write-off`)
      .send({ quantity: '2', reason: 'damaged', note: 'Torn lids' });
    expect(off.status).toBe(201);
    expect(off.body.data.remaining).toBe('3.000');
    expect(await stockOf(product.yogurt)).toBe('13');
    const movement = await withTenant(prisma, MARKET, (tx) =>
      tx.stockMovement.findFirst({ where: { referenceType: 'stock_lot', referenceId: lot.soon } }),
    );
    expect(movement).toMatchObject({ type: 'damage', reason: 'damaged: Torn lids' });
  });
});

describe('fresh — prices and shelf labels', () => {
  it('a buyer sets a branch price now and schedules a change; a supervisor cannot', async () => {
    const supervisor = await api(SUPERVISOR);
    expect(
      (
        await supervisor
          .post('/supermarket/fresh/prices')
          .send({ product_id: product.cheese, branch_id: branchA, price: '180.00' })
      ).status,
    ).toBe(403);
    const buyer = await api(BUYER);
    const now = await buyer
      .post('/supermarket/fresh/prices')
      .send({ product_id: product.cheese, branch_id: branchA, price: '180.00' });
    expect(now.status).toBe(201);
    expect(now.body.data).toMatchObject({ status: 'active', price: '180.00', kind: 'price' });
    const past = await buyer.post('/supermarket/fresh/prices').send({
      product_id: product.bread,
      price: '6.00',
      starts_at: '2020-01-01T00:00:00Z',
    });
    expect(past.body.error.fields.starts_at).toEqual(['invalid']);
    const tomorrow = await buyer.post('/supermarket/fresh/prices').send({
      product_id: product.bread,
      branch_id: null,
      price: '6.00',
      starts_at: `${plusDays(1)}T08:00:00+02:00`,
    });
    expect(tomorrow.body.data).toMatchObject({ status: 'scheduled', branch: null });
    const list = (await buyer.get('/supermarket/fresh/prices')).body.data as { id: string }[];
    expect(list.length).toBeGreaterThanOrEqual(3);
  });

  it("shelf labels list the day's price changes first", async () => {
    const supervisor = await api(SUPERVISOR);
    const todayLabels = (await supervisor.get('/supermarket/fresh/labels')).body.data;
    expect(todayLabels.branch.id).toBe(branchA);
    const changed = (
      todayLabels.products as { id: string; changed: boolean; price: string }[]
    ).filter((p) => p.changed);
    expect(changed.map((p) => p.id).sort()).toEqual([product.cheese, product.yogurt].sort());
    expect(changed.find((p) => p.id === product.cheese)?.price).toBe('180.00');
    const next = (await supervisor.get(`/supermarket/fresh/labels?date=${plusDays(1)}`)).body.data;
    const bread = (
      next.products as { id: string; changed: boolean; price: string; source: string }[]
    ).find((p) => p.id === product.bread);
    expect(bread).toMatchObject({ changed: true, price: '6.00', source: 'all_branches' });
    const printed = await supervisor
      .post('/supermarket/fresh/labels/printed')
      .send({ product_ids: [product.cheese] });
    expect(printed.body.data).toEqual({ printed: 1 });
  });

  it('a cancelled price never starts; cancelling twice is refused', async () => {
    const buyer = await api(BUYER);
    const list = (await buyer.get(`/supermarket/fresh/prices?product_id=${product.bread}`)).body
      .data as { id: string; status: string }[];
    const scheduled = list.find((p) => p.status === 'scheduled')!;
    const cancelled = await buyer.post(`/supermarket/fresh/prices/${scheduled.id}/cancel`);
    expect(cancelled.body.data.status).toBe('cancelled');
    expect((await buyer.post(`/supermarket/fresh/prices/${scheduled.id}/cancel`)).status).toBe(409);
  });
});

describe('fresh — scale labels at the till', () => {
  it('charges the label price and works out the weight', async () => {
    const cashier = await api(CASHIER);
    // 0.250 kg at the branch price of 180.00 = 45.00.
    const label = ean13('220004204500');
    const sale = await cashier.post('/supermarket/sales').send({
      client_key: key(),
      lines: [{ product_id: product.cheese, quantity: '1', barcode: label }],
      payments: [{ method_id: cash, amount: '45.00' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({ total: '45.00', price_changed: false });
    expect(sale.body.data.lines[0]).toMatchObject({
      quantity: '0.250',
      unit_price: '180.00',
      line_total: '45.00',
      scale_label: true,
    });
    expect(await stockOf(product.cheese)).toBe('1.75');
  });

  it('a label printed at another price needs a supervisor', async () => {
    const cashier = await api(CASHIER);
    // 0.250 kg at the old 200.00 = 50.00: no weight gives that at 180.00.
    const label = ean13('220004205000');
    const basket = (extra: object) => ({
      client_key: key(),
      lines: [{ product_id: product.cheese, quantity: '1', barcode: label }],
      payments: [{ method_id: cash, amount: '50.00' }],
      ...extra,
    });
    const alone = await cashier.post('/supermarket/sales').send(basket({}));
    expect(alone.body.error.fields.approval).toEqual(['required']);
    const approved = await cashier
      .post('/supermarket/sales')
      .send(basket({ approval: { user_id: supervisorUser, pin: '4826' } }));
    expect(approved.status).toBe(201);
    expect(approved.body.data).toMatchObject({ total: '50.00', price_changed: true });
  });
});

describe('fresh — isolation and audit', () => {
  it('another company sees nothing of these lots or prices', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get('/supermarket/fresh/lots?show=all')).body.data).toEqual([]);
    expect(
      (await other.post(`/supermarket/fresh/lots/${lot.soon}/markdown`).send({ percent: 50 }))
        .status,
    ).toBe(404);
    expect((await other.get('/supermarket/fresh/prices')).body.data).toEqual([]);
    expect((await (await api(OWNER_CAFE)).get('/supermarket/fresh/options')).status).toBe(404);
  });

  it('every step is audited', async () => {
    const actions = await withTenant(prisma, MARKET, (tx) =>
      tx.auditLog.findMany({ select: { action: true } }),
    );
    const seen = new Set(actions.map((a) => a.action));
    for (const action of [
      'SUPERMARKET_SETTINGS_CHANGED',
      'STOCK_LOT_MARKED_DOWN',
      'STOCK_LOT_WRITTEN_OFF',
      'STORE_PRICE_SCHEDULED',
      'STORE_PRICE_CANCELLED',
      'SHELF_LABELS_PRINTED',
    ])
      expect(seen).toContain(action);
  });
});
