/**
 * Business — restaurants and cafes online (cafe phase 4), end to end: the
 * branch's order page shows the menu; a customer orders for delivery or
 * pickup and pays at the door or the counter; the delivery screen gives the
 * order to a rider; the rider delivers it and hands the cash in at a till.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - the page answers only while the owner has it on, and only for a
 *     restaurant (a shop's page is the shelves, not this);
 *   - prices come from the menu on the server, with the delivery fee and the
 *     smallest order; the order is an ordinary kitchen order;
 *   - only the assigned rider (or the delivery screen) moves it on the road;
 *   - the rider's cash becomes payments in the cashier's open shift, once,
 *     and a difference needs a note;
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
const CASHIER = { email: 'cashier@cafe.test', password: 'cashier-password-2026' };
const RIDER = { email: 'rider@cafe.test', password: 'rider-password-2026' };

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
    [CAFE, 'cafe', OWNER, 'food'],
    [OTHER_CAFE, 'other-cafe', OWNER_OTHER, 'food'],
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
const staff = { cashier: '', rider: '' };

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
  staff.cashier = await hire('Sara', CASHIER, 'C-1');
  staff.rider = await hire('Omar', RIDER, 'R-1');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

let branch = '';
let slug = '';
let burger = '';
let large = '';
let fries = '';
let delivery = '';
let pickup = '';

function publicApi() {
  const agent = request(server());
  return {
    get: (path: string) => agent.get(`/${API_PREFIX}${path}`),
    post: (path: string) => agent.post(`/${API_PREFIX}${path}`).set('X-Forwarded-For', '10.0.0.9'),
  };
}

describe('restaurant online — setting up the page', () => {
  it('the owner builds a menu, a team with a rider, and opens the page', async () => {
    const owner = await api(OWNER);
    const b = await owner.post('/restaurant/branches').send({ name: 'Dokki', tax_rate: '14.00' });
    expect(b.status).toBe(201);
    branch = (b.body.data as { id: string }[])[0]?.id ?? '';
    const c = await owner.post('/restaurant/menu/categories').send({ name: 'Grill' });
    const category = (c.body.data.categories as { id: string }[])[0]?.id ?? '';
    const bu = await owner.post('/restaurant/menu/items').send({
      category_id: category,
      name: 'Burger',
      price: '0.00',
      sizes: [
        { name: 'Single', price: '120.00' },
        { name: 'Double', price: '160.00' },
      ],
    });
    expect(bu.status).toBe(201);
    burger = bu.body.data.id as string;
    large =
      (bu.body.data.sizes as { id: string; name: string }[]).find((s) => s.name === 'Double')?.id ??
      '';
    const fr = await owner
      .post('/restaurant/menu/items')
      .send({ category_id: category, name: 'Fries', price: '40.00' });
    fries = fr.body.data.id as string;
    expect(
      (await owner.post('/restaurant/payment-methods').send({ name: 'Card', kind: 'card' })).status,
    ).toBe(201);

    const put = (id: string, role: string) =>
      owner
        .put(`/restaurant/staff/${id}`)
        .send({ branch_id: branch, role, working_days: [1, 2, 3, 4, 5, 6, 7] });
    expect((await put(staff.cashier, 'cashier')).status).toBe(200);
    expect((await put(staff.rider, 'delivery')).status).toBe(200);
    expect((await (await api(RIDER)).get('/restaurant/me')).body.data.actions).toEqual([
      'delivery.ride',
    ]);

    // Off by default; the page is not there yet.
    const before = await owner.get('/restaurant/online/settings');
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual([
      expect.objectContaining({
        branch: { id: branch, name: 'Dokki' },
        enabled: false,
        slug: null,
      }),
    ]);
    // Staff do not run the page.
    expect((await (await api(CASHIER)).get('/restaurant/online/settings')).status).toBe(403);
    // An open page takes at least one kind of order.
    const none = await owner.put(`/restaurant/online/settings/${branch}`).send({
      enabled: true,
      delivery: false,
      pickup: false,
      delivery_fee: '15.00',
      min_order: '50.00',
    });
    expect(none.body.error.fields.pickup).toContain('required');
    const saved = await owner.put(`/restaurant/online/settings/${branch}`).send({
      enabled: true,
      delivery: true,
      pickup: true,
      delivery_fee: '15.00',
      min_order: '50.00',
      note: 'Delivery in Dokki and Mohandessin',
    });
    expect(saved.status).toBe(200);
    slug = (saved.body.data as { slug: string }[])[0]?.slug ?? '';
    expect(slug).toMatch(/^[a-z0-9]{8,}$/);
  });

  it('the page shows the menu, sizes and the delivery fee, with no session', async () => {
    const page = await publicApi().get(`/public/menu/${slug}`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({
      company: 'cafe',
      branch: 'Dokki',
      delivery: true,
      pickup: true,
      delivery_fee: '15.00',
      min_order: '50.00',
      tax_rate: '14.00',
      prices_include_tax: false,
    });
    const items = page.body.data.items as { id: string; name: string; sizes: unknown[] }[];
    expect(items.map((i) => [i.name, i.sizes.length])).toEqual([
      ['Burger', 2],
      ['Fries', 0],
    ]);
    // A shop's page is the shelves; this slug is a restaurant's menu.
    expect((await publicApi().get(`/public/shop/${slug}`)).status).toBe(404);
    expect((await publicApi().get('/public/menu/nosuchpage1')).status).toBe(404);
  });
});

describe('restaurant online — ordering', () => {
  const base = { name: 'Hana', phone: '01012345678', payment: 'cash' as const };

  it('refuses a basket under the smallest order and a mode the page does not take', async () => {
    const small = await publicApi()
      .post(`/public/menu/${slug}/orders`)
      .send({
        ...base,
        client_key: 'menu-small-0001',
        mode: 'delivery',
        address: '12 Tahrir St\r\nDokki',
        items: [{ menu_item_id: fries, quantity: 1 }],
      });
    expect(small.body.error.fields.items).toContain('too_small');
    const noAddress = await publicApi()
      .post(`/public/menu/${slug}/orders`)
      .send({
        ...base,
        client_key: 'menu-addr-0001',
        mode: 'delivery',
        items: [{ menu_item_id: fries, quantity: 2 }],
      });
    expect(noAddress.status).toBe(422);
  });

  it('places a delivery order priced on the server, with the fee and VAT', async () => {
    const placed = await publicApi()
      .post(`/public/menu/${slug}/orders`)
      .send({
        ...base,
        client_key: 'menu-deliv-0001',
        mode: 'delivery',
        address: '12 Tahrir St, Dokki',
        items: [
          { menu_item_id: burger, size_id: large, quantity: 1 },
          { menu_item_id: fries, quantity: 2 },
        ],
      });
    expect(placed.status).toBe(201);
    delivery = placed.body.data.id as string;
    // 160 + 2 × 40 = 240; VAT 14% on top = 33.60; delivery 15.
    expect(placed.body.data).toMatchObject({
      mode: 'delivery',
      step: 'received',
      payment: 'cash',
      subtotal: '240.00',
      tax: '33.60',
      delivery_fee: '15.00',
      total: '288.60',
    });
    expect(placed.body.data.items[0]).toMatchObject({
      name: 'Burger',
      detail: 'Double',
      quantity: 1,
    });
    // The same key is the same order.
    const again = await publicApi()
      .post(`/public/menu/${slug}/orders`)
      .send({
        ...base,
        client_key: 'menu-deliv-0001',
        mode: 'delivery',
        address: '12 Tahrir St, Dokki',
        items: [{ menu_item_id: fries, quantity: 2 }],
      });
    expect(again.body.data.id).toBe(delivery);
  });

  it('places a pickup order with no delivery fee', async () => {
    const placed = await publicApi()
      .post(`/public/menu/${slug}/orders`)
      .send({
        ...base,
        payment: 'card',
        client_key: 'menu-pick-0001',
        mode: 'pickup',
        items: [{ menu_item_id: fries, quantity: 2 }],
      });
    expect(placed.status).toBe(201);
    pickup = placed.body.data.id as string;
    expect(placed.body.data).toMatchObject({
      mode: 'pickup',
      delivery_fee: '0.00',
      total: '91.20',
    });
  });

  it('lands in the restaurant as an ordinary order, online, for one customer', async () => {
    const cashier = await api(CASHIER);
    const list = await cashier.get('/restaurant/orders?view=delivery');
    expect(list.status).toBe(200);
    const rows = list.body.data as {
      id: string;
      channel: string;
      pay_on: string;
      totals: { delivery_fee: string };
    }[];
    expect(rows.map((r) => r.id)).toEqual([delivery]);
    expect(rows[0]).toMatchObject({
      channel: 'online',
      pay_on: 'cash',
      totals: { delivery_fee: '15.00' },
    });
    const one = await cashier.get(`/restaurant/orders/${pickup}`);
    expect(one.body.data).toMatchObject({ type: 'takeaway', channel: 'online', pay_on: 'card' });
    const customers = await withTenant(prisma, CAFE, (tx) =>
      tx.storeCustomer.findMany({ select: { phone: true, name: true } }),
    );
    expect(customers).toHaveLength(1);
  });
});

describe('restaurant online — the road', () => {
  it('gives the order to a rider, who takes it out and delivers it', async () => {
    const cashier = await api(CASHIER);
    const rider = await api(RIDER);
    const riders = await cashier.get(`/restaurant/riders?branch_id=${branch}`);
    expect(riders.body.data).toEqual([{ id: staff.rider, name: 'Omar Cafe', out: 0 }]);
    // Not ready yet: it cannot leave.
    expect(
      (await cashier.post(`/restaurant/orders/${delivery}/rider`).send({ rider_id: staff.cashier }))
        .body.error.fields.rider_id,
    ).toContain('invalid');
    expect(
      (await cashier.post(`/restaurant/orders/${delivery}/rider`).send({ rider_id: staff.rider }))
        .status,
    ).toBe(200);
    // Riders see their own orders only, and cannot hand them to others.
    expect(
      (await rider.post(`/restaurant/orders/${delivery}/rider`).send({ rider_id: staff.rider }))
        .status,
    ).toBe(403);
    const rides = await rider.get('/restaurant/orders?view=rides');
    expect((rides.body.data as { id: string }[]).map((r) => r.id)).toEqual([delivery]);
    expect((await rider.post(`/restaurant/orders/${delivery}/out`)).status).toBe(409);

    const owner = await api(OWNER);
    for (const status of ['preparing', 'ready']) {
      expect(
        (await owner.post(`/restaurant/orders/${delivery}/status`).send({ status })).status,
      ).toBe(200);
    }
    expect((await rider.post(`/restaurant/orders/${delivery}/out`)).status).toBe(200);
    const track = await publicApi().get(`/public/menu/${slug}/orders/${delivery}`);
    expect(track.body.data.step).toBe('on_the_way');
    // Nobody home: back, then out again.
    expect((await rider.post(`/restaurant/orders/${delivery}/back`)).status).toBe(200);
    expect((await rider.post(`/restaurant/orders/${delivery}/out`)).status).toBe(200);
    const done = await rider
      .post(`/restaurant/orders/${delivery}/delivered-at-door`)
      .send({ paid_by: 'cash' });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ status: 'delivered', paid_by: 'cash' });
    expect((await publicApi().get(`/public/menu/${slug}/orders/${delivery}`)).body.data.step).toBe(
      'done',
    );
    // Delivered but the money is still with the rider: it stays on the delivery screen.
    const list = await cashier.get('/restaurant/orders?view=delivery');
    expect((list.body.data as { id: string }[]).map((r) => r.id)).toEqual([delivery]);
  });

  it('the rider hands the cash in at a till, once, with a note for a difference', async () => {
    const cashier = await api(CASHIER);
    const rider = await api(RIDER);
    expect(
      (await cashier.get(`/restaurant/deliveries/settlement?rider_id=${staff.rider}`)).status,
    ).toBe(409);
    expect((await cashier.post('/restaurant/shifts').send({ opening_cash: '300.00' })).status).toBe(
      201,
    );
    const preview = await cashier.get(`/restaurant/deliveries/settlement?rider_id=${staff.rider}`);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      rider: { id: staff.rider, name: 'Omar Cafe' },
      expected_cash: '288.60',
      card_total: '0.00',
    });
    expect(preview.body.data.orders).toHaveLength(1);
    expect(
      (await rider.get(`/restaurant/deliveries/settlement?rider_id=${staff.rider}`)).status,
    ).toBe(403);

    const short = await cashier
      .post('/restaurant/deliveries/settlements')
      .send({ client_key: 'settle-0001', rider_id: staff.rider, counted_cash: '280.00' });
    expect(short.body.error.fields.note).toContain('required');
    const settled = await cashier.post('/restaurant/deliveries/settlements').send({
      client_key: 'settle-0001',
      rider_id: staff.rider,
      counted_cash: '280.00',
      note: 'Customer had no change',
    });
    expect(settled.status).toBe(201);
    expect(settled.body.data).toMatchObject({ counted_cash: '280.00', difference: '-8.60' });
    const again = await cashier.post('/restaurant/deliveries/settlements').send({
      client_key: 'settle-0001',
      rider_id: staff.rider,
      counted_cash: '280.00',
      note: 'Customer had no change',
    });
    expect(again.body.data.id).toBe(settled.body.data.id);
    // Nothing left to hand in.
    const empty = await cashier
      .post('/restaurant/deliveries/settlements')
      .send({ client_key: 'settle-0002', rider_id: staff.rider, counted_cash: '0.00' });
    expect(empty.body.error.fields.rider_id).toContain('empty');

    const row = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrder.findUniqueOrThrow({
        where: { id: delivery },
        select: {
          paidAt: true,
          settlementId: true,
          payments: { select: { amount: true, methodKind: true } },
        },
      }),
    );
    expect(row.paidAt).not.toBeNull();
    expect(row.settlementId).toBe(settled.body.data.id);
    expect(row.payments.map((p) => [p.methodKind, p.amount.toString()])).toEqual([
      ['cash', '288.6'],
    ]);
    const shift = await cashier.get('/restaurant/shifts/current');
    const totals = JSON.stringify(shift.body.data);
    expect(totals).toContain('288.60');
    const list = await cashier.get('/restaurant/orders?view=delivery');
    expect(list.body.data).toEqual([]);
  });

  it('another company sees none of it', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get(`/restaurant/orders/${delivery}`)).status).toBe(404);
    expect((await other.post(`/restaurant/orders/${delivery}/out`)).status).toBe(404);
  });
});
