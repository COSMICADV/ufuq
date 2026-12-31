/**
 * Business — Supermarket, phase 4 end-to-end: online orders and delivery.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - the owner turns on a branch's order page; the public page lists what is
 *     in stock at the branch's prices; the order form is checked (minimum,
 *     whole pieces) and a repeated tap places one order; the customer joins
 *     the company's one list by phone;
 *   - a picker packs it line by line (picked, swapped, missing); the total
 *     follows; a supervisor gives it to a rider, who takes it out, brings one
 *     back, and marks one delivered;
 *   - at a till, the rider's cash turns each delivered order into a sale:
 *     stock out, a receipt number, the delivery fee, money in the drawer; a
 *     difference needs a note;
 *   - a team member covers another branch; the owner's morning adds up;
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

/** A money string as a number, only to compare in a test. */
function money(value: string): number {
  return Number(value);
}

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

interface Account {
  readonly email: string;
  readonly password: string;
}

const OWNER = { email: 'owner@market.test', password: 'market-owner-password-2026' };
const OWNER_OTHER = { email: 'owner@other-market.test', password: 'other-owner-password-2026' };
const CASHIER = { email: 'cashier@market.test', password: 'cashier-password-2026' };
const SUPERVISOR = { email: 'supervisor@market.test', password: 'supervisor-password-2026' };
const PICKER = { email: 'picker@market.test', password: 'picker-password-2026' };
const RIDER = { email: 'rider@market.test', password: 'rider-password-2026' };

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
const staff = { cashier: '', supervisor: '', picker: '', rider: '' };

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
  staff.picker = await hire('Nour', PICKER, 'P-1');
  staff.rider = await hire('Hany', RIDER, 'R-1');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

const pub = {
  get: (path: string) => request(server()).get(`/${API_PREFIX}/public/shop${path}`),
  post: (path: string) => request(server()).post(`/${API_PREFIX}/public/shop${path}`),
};
const key = (): string => generateId().replace(/-/g, '');

let branchA = '';
let branchB = '';
let storeA = '';
let slug = '';
const product = { rice: '', tomato: '', oil: '', tea: '' };
let orderOne = '';
let orderTwo = '';

async function stockOf(productId: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.productStock.findFirst({ where: { productId, warehouseId: storeA } });
    return row ? row.quantity.toString() : '0';
  });
}

describe('online — the order page', () => {
  it('the owner sets up branches, the team, and turns on the page', async () => {
    const owner = await api(OWNER);
    const a = await owner
      .post('/restaurant/branches')
      .send({ name: 'Nasr City', tax_rate: '14.00' });
    branchA = (a.body.data as { id: string; name: string }[]).find(
      (b) => b.name === 'Nasr City',
    )!.id;
    const b = await owner.post('/restaurant/branches').send({ name: 'Maadi' });
    branchB = (b.body.data as { id: string; name: string }[]).find((x) => x.name === 'Maadi')!.id;
    // Without a warehouse the page cannot open.
    const early = await owner
      .put(`/supermarket/online/settings/${branchA}`)
      .send({ enabled: true, delivery_fee: '15.00', min_order: '50.00' });
    expect(early.body.error.fields.enabled).toContain('warehouse_required');
    const w = await owner
      .post('/warehouses')
      .send({ name_ar: 'Nasr store', name_en: 'Nasr store', type: 'branch' });
    storeA = w.body.data.id as string;
    await owner.patch(`/restaurant/branches/${branchA}`).send({ warehouse_id: storeA });
    for (const [k, sku, unit, price, qty] of [
      ['rice', 'RICE-1', 'piece', '45.00', '50'],
      ['tomato', 'TOM-1', 'kg', '12.50', '20'],
      ['oil', 'OIL-1', 'piece', '99.99', '5'],
      ['tea', 'TEA-1', 'piece', '110.00', '0'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: k,
        name_en: k,
        sku,
        unit,
        cost_price: '10.00',
        selling_price: price,
        ...(qty !== '0'
          ? { initial_stock: { warehouse_id: storeA, quantity: qty, unit_cost: '10.00' } }
          : {}),
      });
      product[k] = r.body.data.id as string;
    }
    await owner.patch(`/supermarket/products/${product.tomato}`).send({ sold_by_weight: true });
    const methods = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Card', kind: 'card' });
    // Cash and card both exist: riders hand in cash; card orders are already paid.
    expect((methods.body.data as { kind: string }[]).map((m) => m.kind).sort()).toEqual([
      'card',
      'cash',
    ]);
    const team = (role: string, branch: string) => ({
      branch_id: branch,
      role,
      working_days: [1, 2, 3, 4, 5, 6, 7],
      shift_start: '09:00',
      shift_end: '22:00',
    });
    for (const [id, role] of [
      [staff.cashier, 'cashier'],
      [staff.supervisor, 'supervisor'],
      [staff.picker, 'picker'],
      [staff.rider, 'delivery'],
    ] as const) {
      const put = await owner.put(`/restaurant/staff/${id}`).send(team(role, branchA));
      expect(put.status, JSON.stringify(put.body)).toBe(200);
    }
    const on = await owner.put(`/supermarket/online/settings/${branchA}`).send({
      enabled: true,
      delivery_fee: '15.00',
      min_order: '50.00',
      note: 'Delivery in 45 minutes',
    });
    expect(on.status).toBe(200);
    const mine = (
      on.body.data as { branch: { id: string }; slug: string; enabled: boolean }[]
    ).find((s) => s.branch.id === branchA)!;
    expect(mine.enabled).toBe(true);
    expect(mine.slug).toMatch(/^[a-z0-9]{10}$/);
    slug = mine.slug;
    // Staff do not set the page up.
    expect(
      (
        await (await api(SUPERVISOR))
          .put(`/supermarket/online/settings/${branchA}`)
          .send({ enabled: false, delivery_fee: '0', min_order: '0' })
      ).status,
    ).toBe(403);
  });

  it('the public page lists what is in stock, at the branch price', async () => {
    const page = await pub.get(`/${slug}`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({
      branch: 'Nasr City',
      delivery_fee: '15.00',
      min_order: '50.00',
      note: 'Delivery in 45 minutes',
    });
    const names = (page.body.data.products as { name_en: string }[]).map((p) => p.name_en);
    expect(names).toEqual(['oil', 'rice', 'tomato']);
    expect((await pub.get(`/${slug}`).query({ q: 'ric' })).body.data.products).toHaveLength(1);
    expect((await pub.get('/nosuchpage1')).status).toBe(404);
  });

  it('checks the order form, places one order per tap, and knows the customer by phone', async () => {
    const form = {
      name: 'Mona Hassan',
      phone: '0100 123 4567',
      address: '12 Abbas El Akkad\nNasr City',
      payment: 'cash',
    };
    const small = await pub.post(`/${slug}/orders`).send({
      ...form,
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1' }],
    });
    expect(small.body.error.fields.lines).toContain('too_small');
    const half = await pub.post(`/${slug}/orders`).send({
      ...form,
      client_key: key(),
      lines: [{ product_id: product.rice, quantity: '1.5' }],
    });
    expect(half.body.error.fields['lines.0.quantity']).toContain('whole');
    const none = await pub.post(`/${slug}/orders`).send({
      ...form,
      client_key: key(),
      lines: [{ product_id: product.tea, quantity: '1' }],
    });
    expect(none.body.error.fields['lines.0.product_id']).toContain('not_found');

    const body = {
      ...form,
      client_key: 'order-one-0001',
      lines: [
        { product_id: product.rice, quantity: '2' },
        { product_id: product.tomato, quantity: '1.5' },
        { product_id: product.oil, quantity: '1' },
      ],
    };
    const placed = await pub.post(`/${slug}/orders`).send(body);
    expect(placed.status).toBe(201);
    // 90 + 18.75 + 99.99 + 15 delivery
    expect(placed.body.data).toMatchObject({
      number: 1,
      status: 'placed',
      subtotal: '208.74',
      delivery_fee: '15.00',
      total: '223.74',
    });
    orderOne = placed.body.data.id as string;
    expect((await pub.post(`/${slug}/orders`).send(body)).body.data.id).toBe(orderOne);
    const two = await pub.post(`/${slug}/orders`).send({
      ...form,
      payment: 'card',
      client_key: 'order-two-0001',
      lines: [{ product_id: product.rice, quantity: '3' }],
    });
    orderTwo = two.body.data.id as string;
    expect(two.body.data.number).toBe(2);
    // Nothing leaves stock until the order is sold.
    expect(await stockOf(product.rice)).toBe('50');
    const customers = (await (await api(CASHIER)).get('/customers').query({ q: 'Mona' })).body.data;
    expect(customers).toHaveLength(1);
    expect(customers[0].phone).toBe('201001234567');
    // The customer follows the order on the page.
    expect((await pub.get(`/${slug}/orders/${orderOne}`)).body.data.status).toBe('placed');
  });
});

describe('online — picking and delivery', () => {
  it('the picker packs line by line; the total follows what was packed', async () => {
    const picker = await api(PICKER);
    const board = await picker.get('/supermarket/online/orders').query({ view: 'active' });
    expect(board.body.data.map((o: { number: number }) => o.number)).toEqual([1, 2]);
    // A cashier at the till does not pick.
    expect(
      (await (await api(CASHIER)).post(`/supermarket/online/orders/${orderOne}/pick`)).status,
    ).toBe(403);
    const started = await picker.post(`/supermarket/online/orders/${orderOne}/pick`);
    expect(started.body.data.status).toBe('picking');
    const lines = started.body.data.lines as { id: string; product_id: string }[];
    const lineOf = (id: string) => lines.find((l) => l.product_id === id)!.id;
    // Not ready while a line waits.
    expect(
      (await picker.post(`/supermarket/online/orders/${orderOne}/ready`)).body.error.fields.lines,
    ).toContain('not_picked');
    await picker
      .put(`/supermarket/online/orders/${orderOne}/lines/${lineOf(product.rice)}`)
      .send({ quantity: '2' });
    await picker
      .put(`/supermarket/online/orders/${orderOne}/lines/${lineOf(product.tomato)}`)
      .send({ quantity: '1.62' });
    // No oil on the shelf: the customer agreed to two more rice instead.
    const swapped = await picker
      .put(`/supermarket/online/orders/${orderOne}/lines/${lineOf(product.oil)}`)
      .send({ quantity: '2', product_id: product.rice });
    expect(swapped.body.data.lines[2]).toMatchObject({ state: 'swapped', charge: '90.00' });
    // The total follows the picking as it happens.
    expect(swapped.body.data.total).toBe('215.25');
    const ready = await picker.post(`/supermarket/online/orders/${orderOne}/ready`);
    // 90 + 20.25 + 90 + 15
    expect(ready.body.data).toMatchObject({ status: 'ready', subtotal: '200.25', total: '215.25' });

    await picker.post(`/supermarket/online/orders/${orderTwo}/pick`);
    const two = (await picker.get(`/supermarket/online/orders/${orderTwo}`)).body.data;
    await picker
      .put(`/supermarket/online/orders/${orderTwo}/lines/${two.lines[0].id as string}`)
      .send({ quantity: '3' });
    expect(
      (await picker.post(`/supermarket/online/orders/${orderTwo}/ready`)).body.data.total,
    ).toBe('150.00');
  });

  it('a supervisor gives orders to a rider; the rider takes them out and delivers', async () => {
    const supervisor = await api(SUPERVISOR);
    const riders = (await supervisor.get('/supermarket/online/riders')).body.data;
    expect(riders).toEqual([{ id: staff.rider, name: 'Hany Market', out: 0 }]);
    expect(
      (
        await supervisor
          .post(`/supermarket/online/orders/${orderOne}/rider`)
          .send({ rider_id: staff.cashier })
      ).body.error.fields.rider_id,
    ).toContain('invalid');
    for (const id of [orderOne, orderTwo])
      expect(
        (
          await supervisor
            .post(`/supermarket/online/orders/${id}/rider`)
            .send({ rider_id: staff.rider })
        ).status,
      ).toBe(200);
    const rider = await api(RIDER);
    const run = (await rider.get('/supermarket/online/orders').query({ view: 'mine' })).body.data;
    expect(run.map((o: { number: number }) => o.number)).toEqual([1, 2]);
    // A rider sees their own run, not the branch board.
    expect((await rider.post(`/supermarket/online/orders/${orderOne}/pick`)).status).toBe(403);
    for (const id of [orderOne, orderTwo])
      expect((await rider.post(`/supermarket/online/orders/${id}/out`)).body.data.status).toBe(
        'out_for_delivery',
      );
    // Nobody home: back to the branch, then out again.
    expect((await rider.post(`/supermarket/online/orders/${orderTwo}/back`)).body.data.status).toBe(
      'ready',
    );
    await rider.post(`/supermarket/online/orders/${orderTwo}/out`);
    const one = await rider
      .post(`/supermarket/online/orders/${orderOne}/delivered`)
      .send({ paid_by: 'cash' });
    expect(one.body.data).toMatchObject({ status: 'delivered', paid_by: 'cash' });
    await rider.post(`/supermarket/online/orders/${orderTwo}/delivered`).send({ paid_by: 'card' });
    expect((await pub.get(`/${slug}/orders/${orderOne}`)).body.data.status).toBe('delivered');
    // A delivered order is not cancelled.
    expect(
      (
        await supervisor
          .post(`/supermarket/online/orders/${orderOne}/cancel`)
          .send({ reason: 'No' })
      ).status,
    ).toBe(409);
  });

  it('at a till, the rider hands in the cash: each order becomes a sale', async () => {
    const cashier = await api(CASHIER);
    expect(
      (await cashier.get('/supermarket/online/settlement').query({ rider_id: staff.rider })).status,
    ).toBe(409);
    await cashier.post('/supermarket/shifts').send({ opening_cash: '300.00' });
    const preview = await cashier
      .get('/supermarket/online/settlement')
      .query({ rider_id: staff.rider });
    expect(preview.body.data).toMatchObject({ expected_cash: '215.25', card_total: '150.00' });
    const short = await cashier
      .post('/supermarket/online/settlements')
      .send({ client_key: key(), rider_id: staff.rider, counted_cash: '210.00' });
    expect(short.body.error.fields.note).toContain('required');
    const body = {
      client_key: 'settle-0001',
      rider_id: staff.rider,
      counted_cash: '210.00',
      note: 'Customer was short 5.25',
    };
    const settled = await cashier.post('/supermarket/online/settlements').send(body);
    expect(settled.status).toBe(201);
    expect(settled.body.data).toMatchObject({ difference: '-5.25', counted_cash: '210.00' });
    expect(settled.body.data.sales).toHaveLength(2);
    expect((await cashier.post('/supermarket/online/settlements').send(body)).body.data.id).toBe(
      settled.body.data.id,
    );
    // Stock left now: 2 + 2 (the swap) + 3 rice, 1.62 kg of tomatoes.
    expect(await stockOf(product.rice)).toBe('43');
    expect(await stockOf(product.tomato)).toBe('18.38');
    expect(await stockOf(product.oil)).toBe('5');
    const sale = await cashier.get(`/supermarket/sales/${settled.body.data.sales[0].id as string}`);
    expect(sale.body.data).toMatchObject({
      total: '215.25',
      delivery_fee: '15.00',
      price_changed: false,
      customer: { name: 'Mona Hassan' },
    });
    const order = (await cashier.get(`/supermarket/online/orders/${orderOne}`)).body.data;
    expect(order).toMatchObject({ status: 'settled', sale: { number: sale.body.data.number } });
    // The cash went into this till; the card order is counted as card.
    const till = await cashier.get('/supermarket/shifts/current');
    expect(till.body.data.expected_cash).toBe('515.25');
  });
});

describe('online — more than one branch', () => {
  it('a cashier covers another branch: their till there sells there', async () => {
    const owner = await api(OWNER);
    const covers = await owner
      .put(`/supermarket/team/${staff.supervisor}/covers`)
      .send({ branch_ids: [branchB] });
    expect(covers.body.data[staff.supervisor]).toEqual([branchB]);
    const supervisor = await api(SUPERVISOR);
    const opened = await supervisor
      .post('/supermarket/shifts')
      .send({ opening_cash: '100.00', branch_id: branchB });
    expect(opened.status).toBe(201);
    expect(opened.body.data.branch.id).toBe(branchB);
    const me = (await supervisor.get('/supermarket/me')).body.data;
    expect(me.branch.id).toBe(branchB);
    // A branch nobody gave them stays out of reach.
    const cashier = await api(CASHIER);
    expect(
      (
        await cashier
          .get('/supermarket/online/orders')
          .query({ view: 'active', branch_id: branchB })
      ).status,
    ).toBe(404);
  });

  it("the owner's morning adds up the day", async () => {
    const owner = await api(OWNER);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO }).format(new Date());
    const day = await owner.get('/supermarket/dashboard').query({ date: today });
    expect(day.status).toBe(200);
    const nasr = day.body.data.branches.find(
      (b: { branch: { id: string } }) => b.branch.id === branchA,
    );
    expect(nasr).toMatchObject({
      sales: '365.25',
      baskets: 2,
      online_orders: 2,
      online_sales: '365.25',
    });
    expect(day.body.data.totals.sales).toBe('365.25');
    // The rider handed in 5.25 less than expected.
    expect(nasr.cash_difference).toBe('-5.25');
    expect(day.body.data.attention.riders_unsettled).toBe(0);
    expect((await (await api(SUPERVISOR)).get('/supermarket/dashboard')).status).toBe(403);
  });

  it("the owner's overview counts the same sales, for the day and the month", async () => {
    const owner = await api(OWNER);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO }).format(new Date());
    const day = await owner.get('/overview').query({ period: 'day', date: today });
    expect(day.status).toBe(200);
    expect(day.body.data).toMatchObject({ period: 'day', from: today, to: today, sells: true });
    expect(day.body.data.sales.total).toBe('365.25');
    expect(day.body.data.sales.invoices).toBe(2);
    expect(day.body.data.sales.series).toHaveLength(24);
    expect(day.body.data.attention.tills_with_difference).toBeGreaterThanOrEqual(0);
    const month = await owner.get('/overview').query({ period: 'month', date: today });
    expect(month.status).toBe(200);
    expect(money(month.body.data.sales.total)).toBeGreaterThanOrEqual(365.25);
    expect((await owner.get('/overview').query({ period: 'year' })).status).toBe(422);
    expect((await (await api(SUPERVISOR)).get('/overview')).status).toBe(403);
    const other = await (await api(OWNER_OTHER))
      .get('/overview')
      .query({ period: 'day', date: today });
    expect(other.body.data.sales.total).toBe('0.00');
  });

  it('another company sees none of it', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get(`/supermarket/online/orders/${orderOne}`)).status).toBe(404);
    expect((await other.get('/supermarket/online/settings')).body.data).toEqual([]);
  });
});
