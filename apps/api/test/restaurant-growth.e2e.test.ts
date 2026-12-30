/**
 * Business — restaurants: delivery areas and apps, timed offers, combos made
 * of menu dishes, table bookings, and orders kept by a till without a
 * connection.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - an area sets the fee, at the till and on the public page, and once a
 *     branch has areas every delivery needs one;
 *   - an app's order is paid through the app's own method at once, is never
 *     typed in twice, and the report shows what the app keeps;
 *   - an offer changes the price only on its days, and the public page shows
 *     the price the order is then charged;
 *   - a combo's dishes use their own recipes and reach their own stations,
 *     and never touch the bill;
 *   - one table is never booked twice for the same time;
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
let grill = '';
let burger = '';
let large = '';
let fries = '';
let cola = '';
let bar = '';
let shift = '';
let seq = 0;
const key = (): string => `growth-order-${String((seq += 1)).padStart(4, '0')}`;

type Line = {
  id: string;
  name: string;
  combo_of: string | null;
  line_total: string;
  unit_price: string;
  offer?: string;
  full_price?: string;
  station: { name: string } | null;
};

function publicApi() {
  const agent = request(server());
  return {
    get: (path: string) => agent.get(`/${API_PREFIX}${path}`),
    post: (path: string) => agent.post(`/${API_PREFIX}${path}`).set('X-Forwarded-For', '10.0.0.9'),
  };
}

describe('restaurant growth — setting up', () => {
  it('a branch, a menu with a bar, a team and an open shift', async () => {
    const owner = await api(OWNER);
    const b = await owner.post('/restaurant/branches').send({ name: 'Dokki', tax_rate: '14.00' });
    branch = (b.body.data as { id: string }[])[0]?.id ?? '';
    const st = await owner.post('/restaurant/stations').send({ name: 'Bar' });
    bar = (st.body.data as { id: string }[])[0]?.id ?? '';
    await owner.post('/restaurant/menu/categories').send({ name: 'Grill' });
    const c = await owner
      .post('/restaurant/menu/categories')
      .send({ name: 'Drinks', station_id: bar });
    const categories = c.body.data.categories as { id: string; name: string }[];
    grill = categories.find((x) => x.name === 'Grill')?.id ?? '';
    const drinks = categories.find((x) => x.name === 'Drinks')?.id ?? '';
    const bu = await owner.post('/restaurant/menu/items').send({
      category_id: grill,
      name: 'Burger',
      price: '0.00',
      sizes: [
        { name: 'Single', price: '120.00' },
        { name: 'Double', price: '160.00' },
      ],
    });
    burger = bu.body.data.id as string;
    large =
      (bu.body.data.sizes as { id: string; name: string }[]).find((s) => s.name === 'Double')?.id ??
      '';
    const item = async (category_id: string, name: string, price: string): Promise<string> =>
      (await owner.post('/restaurant/menu/items').send({ category_id, name, price })).body.data
        .id as string;
    fries = await item(grill, 'Fries', '40.00');
    cola = await item(drinks, 'Cola', '25.00');
    for (const [id, role] of [
      [staff.cashier, 'cashier'],
      [staff.rider, 'waiter'],
    ])
      await owner
        .put(`/restaurant/staff/${id ?? ''}`)
        .send({ branch_id: branch, role, working_days: [1, 2, 3, 4, 5, 6, 7] });
    const s = await (await api(CASHIER))
      .post('/restaurant/shifts')
      .send({ opening_cash: '100.00' });
    expect(s.status).toBe(201);
    shift = s.body.data.id as string;
    expect(shift).not.toBe('');
    const page = await owner.put(`/restaurant/online/settings/${branch}`).send({
      enabled: true,
      delivery: true,
      pickup: true,
      delivery_fee: '15.00',
      min_order: '50.00',
    });
    slug = (page.body.data as { slug: string }[])[0]?.slug ?? '';
  });
});

describe('restaurant growth — delivery areas', () => {
  let near = '';
  let far = '';
  const order = (more: object = {}) => ({
    client_key: key(),
    type: 'delivery',
    customer_name: 'Mona',
    customer_phone: '01001234567',
    delivery_address: '12 Tahrir St',
    items: [{ menu_item_id: fries, quantity: 2 }],
    ...more,
  });

  it('a phone order has no fee until the owner adds areas', async () => {
    const cashier = await api(CASHIER);
    const free = await cashier.post('/restaurant/orders').send(order());
    expect(free.status).toBe(201);
    expect(free.body.data.totals.delivery_fee).toBe('0.00');

    const zone = { name: 'Dokki', fee: '20.00', min_order: '0.00' };
    expect((await cashier.post('/restaurant/delivery/zones').send(zone)).status).toBe(403);
    const owner = await api(OWNER);
    await owner.post('/restaurant/delivery/zones').send({ ...zone, branch_id: branch });
    const again = await owner
      .post('/restaurant/delivery/zones')
      .send({ ...zone, name: 'dokki', branch_id: branch });
    expect(again.body.error.fields.name).toContain('already_taken');
    const both = await owner
      .post('/restaurant/delivery/zones')
      .send({ name: 'Zamalek', fee: '35.00', min_order: '150.00', branch_id: branch });
    expect(both.status).toBe(201);
    const list = both.body.data as { id: string; name: string }[];
    expect(list.map((z) => z.name)).toEqual(['Dokki', 'Zamalek']);
    near = list[0]?.id ?? '';
    far = list[1]?.id ?? '';
    expect((await cashier.get('/restaurant/delivery/zones')).body.data).toHaveLength(2);
  });

  it('then every delivery needs one, and its fee is in the total', async () => {
    const cashier = await api(CASHIER);
    const none = await cashier.post('/restaurant/orders').send(order());
    expect(none.body.error.fields.zone_id).toContain('required');
    const made = await cashier.post('/restaurant/orders').send(order({ zone_id: far }));
    expect(made.status).toBe(201);
    // 80.00 + 14% = 91.20, and 35.00 for the road.
    expect(made.body.data.totals).toMatchObject({ delivery_fee: '35.00', total: '126.20' });
    expect(made.body.data.zone).toEqual({ id: far, name: 'Zamalek' });
  });

  it('the public page asks for the area, with its own smallest order', async () => {
    const page = await publicApi().get(`/public/menu/${slug}`);
    expect(page.body.data.zones).toEqual([
      { id: near, name: 'Dokki', fee: '20.00', min_order: '0.00' },
      { id: far, name: 'Zamalek', fee: '35.00', min_order: '150.00' },
    ]);
    const place = (more: object) =>
      publicApi()
        .post(`/public/menu/${slug}/orders`)
        .send({
          client_key: key(),
          name: 'Hany',
          phone: '01055555555',
          mode: 'delivery',
          address: '5 Gezira St',
          payment: 'cash',
          items: [{ menu_item_id: fries, quantity: 1 }],
          ...more,
        });
    expect((await place({})).body.error.fields.zone_id).toContain('required');
    expect((await place({ zone_id: far })).body.error.fields.items).toContain('too_small');
    const ok = await place({ zone_id: near });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ delivery_fee: '20.00', total: '65.60' });
  });

  it('an area taken off stays on its old orders and is no longer offered', async () => {
    const owner = await api(OWNER);
    const left = await owner
      .patch(`/restaurant/delivery/zones/${far}`)
      .send({ name: 'Zamalek', fee: '35.00', min_order: '150.00', archived: true });
    expect((left.body.data as unknown[]).length).toBe(1);
    const cashier = await api(CASHIER);
    const gone = await cashier.post('/restaurant/orders').send(order({ zone_id: far }));
    expect(gone.body.error.fields.zone_id).toContain('not_found');
  });
});

describe('restaurant growth — delivery apps', () => {
  let talabat = '';

  it('the owner adds an app, and it gets a payment method of its own', async () => {
    const owner = await api(OWNER);
    const cash = await owner.get('/restaurant/payment-methods');
    const cashName = (cash.body.data as { name: string }[])[0]?.name ?? '';
    const clash = await owner
      .post('/restaurant/delivery/apps')
      .send({ name: cashName, commission: '20' });
    expect(clash.body.error.fields.name).toContain('already_taken');
    const made = await owner
      .post('/restaurant/delivery/apps')
      .send({ name: 'Talabat', commission: '20.00' });
    expect(made.status).toBe(201);
    talabat = (made.body.data as { id: string }[])[0]?.id ?? '';
    const methods = await owner.get('/restaurant/payment-methods');
    expect(methods.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Talabat', kind: 'other' })]),
    );
    // What it keeps is the owner's business.
    const seen = await (await api(CASHIER)).get('/restaurant/delivery/apps');
    expect(seen.body.data).toEqual([{ id: talabat, name: 'Talabat' }]);
  });

  it('its order is paid by the app, once, and never enters the drawer', async () => {
    const cashier = await api(CASHIER);
    const body = {
      client_key: key(),
      type: 'takeaway',
      app_id: talabat,
      app_reference: 'TB-9912',
      items: [{ menu_item_id: burger, size_id: large, quantity: 1 }],
    };
    const drawer = async (): Promise<string> =>
      (await cashier.get('/restaurant/shifts/current')).body.data.expected_cash as string;
    const before = await drawer();
    const made = await cashier.post('/restaurant/orders').send(body);
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({
      channel: 'app',
      app: { name: 'Talabat', reference: 'TB-9912' },
      totals: { total: '182.40' },
      payment: { status: 'paid', due: '0.00' },
    });
    expect(made.body.data.payment.lines[0]).toMatchObject({ method: 'Talabat', amount: '182.40' });
    expect(made.body.data.totals.app_commission).toBeUndefined();
    expect(await drawer()).toBe(before);

    const twice = await cashier
      .post('/restaurant/orders')
      .send({ ...body, client_key: key(), app_reference: 'tb-9912' });
    expect(twice.body.error.fields.app_reference).toContain('already_taken');
    const dine = await cashier
      .post('/restaurant/orders')
      .send({ ...body, client_key: key(), type: 'delivery', app_reference: 'TB-1' });
    expect(dine.status).toBe(422);
  });

  it('the report shows what the app sold, keeps and owes', async () => {
    const report = await (await api(OWNER)).get('/restaurant/sales');
    expect(report.status).toBe(200);
    expect(report.body.data.apps).toEqual([
      { app_id: talabat, orders: 1, total: '182.40', commission: '36.48', net: '145.92' },
    ]);
    expect((report.body.data.by_channel as { key: string }[]).map((c) => c.key).sort()).toEqual([
      'app',
      'online',
      'pos',
    ]);
  });
});

describe('restaurant growth — timed offers', () => {
  let offer = '';
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: CAIRO })).getDay() || 7;
  const body = (more: object = {}) => ({
    name: 'Happy hour',
    percent: '25.00',
    days: [],
    start_time: '00:00',
    end_time: '00:00',
    category_ids: [grill],
    item_ids: [],
    ...more,
  });
  const sell = async (size = large) =>
    (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: key(),
      type: 'takeaway',
      items: [
        { menu_item_id: burger, size_id: size, quantity: 2 },
        { menu_item_id: cola, quantity: 1 },
      ],
    });

  it('takes its percentage off what it covers, and the line says so', async () => {
    const owner = await api(OWNER);
    expect((await (await api(CASHIER)).post('/restaurant/menu/offers').send(body())).status).toBe(
      403,
    );
    const bad = await owner.post('/restaurant/menu/offers').send(body({ category_ids: [branch] }));
    expect(bad.body.error.fields.category_ids).toContain('not_found');
    const made = await owner.post('/restaurant/menu/offers').send(body());
    expect(made.status).toBe(201);
    offer = (made.body.data as { id: string }[])[0]?.id ?? '';

    const sold = await sell();
    const lines = sold.body.data.items as Line[];
    // 160.00 less 25% = 120.00 each; the cola is not in the offer.
    expect(lines[0]).toMatchObject({
      unit_price: '120.00',
      line_total: '240.00',
      offer: 'Happy hour',
      full_price: '160.00',
    });
    expect(lines[1]?.offer).toBeUndefined();
    expect(sold.body.data.totals.subtotal).toBe('265.00');
  });

  it('the till and the public page show the price that will be charged', async () => {
    const menu = await (await api(CASHIER)).get('/restaurant/menu');
    const item = (menu.body.data.items as { id: string; price: string; offer: unknown }[]).find(
      (i) => i.id === fries,
    );
    expect(item).toMatchObject({ price: '40.00', offer: { name: 'Happy hour', percent: '25.00' } });
    expect(menu.body.data.offers_change_in).toBeGreaterThan(0);
    const page = await publicApi().get(`/public/menu/${slug}`);
    const shown = (page.body.data.items as { id: string }[]).find((i) => i.id === fries);
    expect(shown).toMatchObject({ price: '30.00', full_price: '40.00' });
  });

  it('not on another day, not when off; an offline order keeps the price of its moment', async () => {
    const owner = await api(OWNER);
    const other = (today % 7) + 1;
    await owner
      .patch(`/restaurant/menu/offers/${offer}`)
      .send(body({ days: [((other + 1) % 7) + 1] }));
    expect(((await sell()).body.data.items as Line[])[0]?.unit_price).toBe('160.00');
    await owner.patch(`/restaurant/menu/offers/${offer}`).send(body({ active: false }));
    expect(((await sell()).body.data.items as Line[])[0]?.unit_price).toBe('160.00');

    // Yesterday only: an order the till kept since then is priced as of then.
    const yesterday = today === 1 ? 7 : today - 1;
    await owner.patch(`/restaurant/menu/offers/${offer}`).send(body({ days: [yesterday] }));
    const takenAt = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const kept = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: key(),
      type: 'takeaway',
      taken_at: takenAt,
      items: [{ menu_item_id: fries, quantity: 1 }],
    });
    expect(kept.status).toBe(201);
    expect((kept.body.data.items as Line[])[0]?.unit_price).toBe('30.00');
    expect(kept.body.data.created_at).toBe(takenAt);
    const old = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: key(),
      type: 'takeaway',
      taken_at: new Date(Date.now() - 72 * 3_600_000).toISOString(),
      items: [{ menu_item_id: fries, quantity: 1 }],
    });
    expect(old.body.error.fields.taken_at).toContain('invalid');
    await owner
      .patch(`/restaurant/menu/offers/${offer}`)
      .send(body({ active: false, archived: true }));
    expect((await owner.get('/restaurant/menu/offers')).body.data).toEqual([]);
  });
});

describe('restaurant growth — combos', () => {
  let group = '';
  let choices: { id: string; name: string }[] = [];
  let combo = '';

  it('a choice can be a dish of the menu, in one of its sizes', async () => {
    const owner = await api(OWNER);
    const save = (list: object[]) =>
      owner
        .post('/restaurant/menu/groups')
        .send({ name: 'Combo parts', min_choices: 2, max_choices: 2, choices: list });
    const noSize = await save([
      { name: 'Burger', price: '0.00', menu_item_id: burger },
      { name: 'Cola', price: '0.00', menu_item_id: cola },
    ]);
    expect(noSize.body.error.fields['choices.0.size_id']).toContain('required');
    const made = await save([
      { name: 'Double burger', price: '0.00', menu_item_id: burger, size_id: large },
      { name: 'Cola', price: '0.00', menu_item_id: cola },
      { name: 'Fries', price: '10.00', menu_item_id: fries },
    ]);
    expect(made.status).toBe(201);
    group = made.body.data.id as string;
    choices = made.body.data.choices as { id: string; name: string }[];
    const c = await owner
      .post('/restaurant/menu/items')
      .send({ category_id: grill, name: 'Lunch combo', price: '170.00' });
    combo = c.body.data.id as string;
    expect(
      (await owner.put(`/restaurant/menu/items/${combo}/groups`).send({ group_ids: [group] }))
        .status,
    ).toBe(200);
  });

  it('its dishes use their own recipes, reach their stations, and never touch the bill', async () => {
    const owner = await api(OWNER);
    const syrup = generateId();
    await withTenant(prisma, CAFE, async (tx) => {
      await tx.product.create({
        data: {
          id: syrup,
          companyId: CAFE,
          sku: 'SYR',
          nameAr: 'شراب',
          nameEn: 'Syrup',
          unit: 'ml',
          costPrice: '0.02',
        },
      });
    });
    const recipe = await owner
      .put(`/restaurant/menu/items/${cola}/recipe`)
      .send({ lines: [{ product_id: syrup, quantity: '50' }] });
    expect(recipe.status).toBe(200);

    const cashier = await api(CASHIER);
    const id = (name: string): string => choices.find((c) => c.name === name)?.id ?? '';
    const made = await cashier.post('/restaurant/orders').send({
      client_key: key(),
      type: 'takeaway',
      items: [
        {
          menu_item_id: combo,
          quantity: 2,
          choice_ids: [id('Double burger'), id('Cola')],
        },
      ],
    });
    expect(made.status).toBe(201);
    const lines = made.body.data.items as Line[];
    expect(lines.map((l) => [l.name, l.line_total, l.station?.name ?? null])).toEqual([
      ['Lunch combo', '340.00', null],
      ['Burger', '0.00', null],
      ['Cola', '0.00', 'Bar'],
    ]);
    expect(lines[1]?.combo_of).toBe(lines[0]?.id);
    expect(made.body.data.items[0].options).toEqual([
      expect.objectContaining({ name: 'Double burger', dish: true }),
      expect.objectContaining({ name: 'Cola', dish: true }),
    ]);
    expect(made.body.data.totals.subtotal).toBe('340.00');
    // 2 colas × 50 ml × 0.02.
    const seen = await owner.get(`/restaurant/orders/${made.body.data.id as string}`);
    expect(seen.body.data.totals.cost).toBe('2.00');

    // Paying by item: the line sold is all there is to pay for.
    const methods = await cashier.get('/restaurant/payment-methods');
    const cash = (methods.body.data as { id: string; kind: string }[]).find(
      (x) => x.kind === 'cash',
    )?.id;
    const part = await cashier
      .post(`/restaurant/orders/${made.body.data.id as string}/payments`)
      .send({
        client_key: key(),
        method_id: cash,
        amount: '1.00',
        items: [{ item_id: lines[1]?.id, quantity: 1 }],
      });
    expect(part.status).toBe(422);
    const all = await cashier
      .post(`/restaurant/orders/${made.body.data.id as string}/payments`)
      .send({
        client_key: key(),
        method_id: cash,
        amount: made.body.data.totals.total,
        items: [{ item_id: lines[0]?.id, quantity: 2 }],
      });
    expect(all.status).toBe(200);
    expect(all.body.data.payment.status).toBe('paid');
  });

  it('a dish that is sold out cannot be chosen', async () => {
    const owner = await api(OWNER);
    await owner.patch(`/restaurant/menu/items/${cola}`).send({ available: false });
    const made = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: key(),
      type: 'takeaway',
      items: [
        { menu_item_id: combo, quantity: 1, choice_ids: choices.slice(0, 2).map((c) => c.id) },
      ],
    });
    expect(made.body.error.fields[`items.0.groups.${group}`]).toContain('not_active');
    await owner.patch(`/restaurant/menu/items/${cola}`).send({ available: true });
  });
});

describe('restaurant growth — bookings', () => {
  let table = '';
  let booked = '';
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const body = (time: string, more: object = {}) => ({
    table_id: table,
    name: 'Nour',
    phone: '01001112223',
    guests: 4,
    date: day,
    time,
    minutes: 120,
    note: 'Window\nBirthday',
    ...more,
  });

  it('books a table on the company clock, and refuses the same table at the same time', async () => {
    const owner = await api(OWNER);
    const t = await owner
      .post('/restaurant/tables')
      .send({ branch_id: branch, label: '7', seats: 4 });
    table = (t.body.data as { id: string }[])[0]?.id ?? '';
    const cashier = await api(CASHIER);
    const made = await cashier.post('/restaurant/reservations').send(body('20:00'));
    expect(made.status).toBe(201);
    booked = made.body.data.id as string;
    expect(made.body.data).toMatchObject({ status: 'booked', guests: 4, table: { label: '7' } });
    expect(
      new Date(made.body.data.starts_at as string).toLocaleTimeString('en-GB', {
        timeZone: CAIRO,
        hour: '2-digit',
        minute: '2-digit',
      }),
    ).toBe('20:00');
    const clash = await cashier.post('/restaurant/reservations').send(body('21:30'));
    expect(clash.body.error.fields.table_id).toContain('already_taken');
    // Right after it, or with no table yet, is fine.
    expect((await cashier.post('/restaurant/reservations').send(body('22:00'))).status).toBe(201);
    expect(
      (await cashier.post('/restaurant/reservations').send(body('20:30', { table_id: null })))
        .status,
    ).toBe(201);
    const list = await cashier.get(`/restaurant/reservations?date=${day}`);
    expect((list.body.data as unknown[]).length).toBe(3);
    const past = await cashier
      .post('/restaurant/reservations')
      .send(body('20:00', { date: '2020-01-01' }));
    expect(past.body.error.fields.date).toContain('invalid');
  });

  it('a cancelled one frees its table, and cannot come back once it is taken', async () => {
    const cashier = await api(CASHIER);
    const status = (id: string, value: string) =>
      cashier.patch(`/restaurant/reservations/${id}/status`).send({ status: value });
    expect((await status(booked, 'cancelled')).body.data.status).toBe('cancelled');
    expect((await cashier.post('/restaurant/reservations').send(body('19:30'))).status).toBe(201);
    expect((await status(booked, 'booked')).body.error.fields.table_id).toContain('already_taken');
    // A waiter reads the book and changes nothing.
    const waiter = await api(RIDER);
    expect((await waiter.get(`/restaurant/reservations?date=${day}`)).status).toBe(200);
    expect((await waiter.post('/restaurant/reservations').send(body('12:00'))).status).toBe(403);
  });

  it('a table booked for the next hours says so', async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const parts = (o: Intl.DateTimeFormatOptions): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO, hourCycle: 'h23', ...o }).format(soon);
    const cashier = await api(CASHIER);
    const made = await cashier.post('/restaurant/reservations').send(
      body(parts({ hour: '2-digit', minute: '2-digit' }), {
        date: parts({ year: 'numeric', month: '2-digit', day: '2-digit' }),
      }),
    );
    expect(made.status).toBe(201);
    const tables = await cashier.get('/restaurant/tables');
    expect((tables.body.data as { reserved: unknown }[])[0]?.reserved).toMatchObject({
      name: 'Nour',
      guests: 4,
    });
  });
});

describe('restaurant growth — kept apart', () => {
  it('another company sees nothing and changes nothing', async () => {
    const other = await api(OWNER_OTHER);
    await other.post('/restaurant/branches').send({ name: 'Theirs', tax_rate: '14.00' });
    for (const path of [
      '/restaurant/delivery/zones',
      '/restaurant/delivery/apps',
      '/restaurant/menu/offers',
      '/restaurant/reservations',
    ])
      expect((await other.get(path)).body.data).toEqual([]);
    const zones = await (await api(OWNER)).get('/restaurant/delivery/zones');
    const zone = (zones.body.data as { id: string }[])[0]?.id ?? '';
    expect(
      (
        await other
          .patch(`/restaurant/delivery/zones/${zone}`)
          .send({ name: 'x', fee: '0.00', min_order: '0.00' })
      ).status,
    ).toBe(404);
    // A shop is not a restaurant.
    expect((await (await api(OWNER_SHOP)).get('/restaurant/delivery/apps')).status).not.toBe(200);
  });
});
