/**
 * Business — Restaurants & Cafés, phase R1 end-to-end: branches, the team,
 * the visual menu, tables, and orders from the POS through the kitchen to
 * the waiter or the pickup counter.
 *
 * What is proved over HTTP, with row-level security enforced (the connection
 * runs as `ufuq_app`):
 *   - a company that is not a restaurant has no restaurant routes (404);
 *   - only the owner sets up branches, the menu, tables and the team;
 *   - prices are computed on the server from the menu, never from the screen;
 *   - a repeated "Confirm" returns the first order (no duplicates);
 *   - the kitchen receives each order at once (live event) and never sees prices;
 *   - "Done" sends dine-in orders to the waiter and take-away to the pickup counter;
 *   - each branch's staff see only their own branch; another company sees nothing;
 *   - only allowed status moves happen, and every move is kept in the order history.
 */

import http from 'node:http';
import type { IncomingMessage } from 'node:http';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword, PERMISSIONS, ROLE_PERMISSIONS, SYSTEM_ROLES } from '@ufuq/auth';
import type { Env } from '@ufuq/config';
import { generateId, withPlatformContext, withTenant } from '@ufuq/db';
import type { PrismaClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';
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
import { RestaurantEvents } from '../src/restaurant/restaurant-events.js';
import type { OrderEvent } from '../src/restaurant/restaurant-events.js';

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
const WAITER = { email: 'waiter@cafe.test', password: 'waiter-password-2026' };
const KITCHEN = { email: 'kitchen@cafe.test', password: 'kitchen-password-2026' };
const CASHIER_B = { email: 'cashier-b@cafe.test', password: 'cashier-b-password-2026' };

const APP_INFO: AppInfo = { name: 'ufuq-api-test', version: '0.0.0-test' };
const CAIRO = 'Africa/Cairo';

// The smallest valid PNG large enough for the photo check (64 × 64).
function png(width = 64, height = 64): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([header, ihdr, Buffer.alloc(32)]);
}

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
    [SHOP, 'shop', OWNER_SHOP, 'fitness'],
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
const staff = { cashier: '', waiter: '', kitchen: '', cashierB: '' };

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
  staff.waiter = await hire('Karim', WAITER, 'W-1');
  staff.kitchen = await hire('Hassan', KITCHEN, 'K-1');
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
let table1 = '';
let burger = '';
let sizeLarge = '';
let extraCheese = '';
let noOnion = '';
let latte = '';
let dineInOrder = '';
let takeawayOrder = '';
const events: OrderEvent[] = [];

describe('restaurant — access and setup', () => {
  it('a company that is not a restaurant has no restaurant routes', async () => {
    const shop = await api(OWNER_SHOP);
    const me = await shop.get('/restaurant/me');
    expect(me.status).toBe(200);
    expect(me.body.data.enabled).toBe(false);
    expect((await shop.get('/restaurant/branches')).status).toBe(404);
    expect((await shop.post('/restaurant/branches').send({ name: 'X' })).status).toBe(404);
  });

  it('the owner creates branches; names are unique; staff cannot', async () => {
    const owner = await api(OWNER);
    const a = await owner
      .post('/restaurant/branches')
      .send({ name: 'New Cairo', tax_rate: '14.00', service_rate: '12.00' });
    expect(a.status).toBe(201);
    branchA =
      (a.body.data as { id: string; name: string }[]).find((b) => b.name === 'New Cairo')?.id ?? '';
    const b = await owner
      .post('/restaurant/branches')
      .send({ name: 'Nasr City', address: 'Abbas El Akkad' });
    branchB =
      (b.body.data as { id: string; name: string }[]).find((x) => x.name === 'Nasr City')?.id ?? '';
    expect(branchA).not.toBe('');
    expect(branchB).not.toBe('');
    const dup = await owner.post('/restaurant/branches').send({ name: 'new cairo' });
    expect(dup.status).toBe(422);
    expect(dup.body.error.fields.name).toContain('already_taken');
    // An employee not on the team has no restaurant access at all.
    const cashier = await api(CASHIER);
    expect((await cashier.post('/restaurant/branches').send({ name: 'Mine' })).status).toBe(403);
    expect((await cashier.get('/restaurant/menu')).status).toBe(403);
  });

  it('the owner puts each employee in one branch with one role and a shift', async () => {
    const owner = await api(OWNER);
    const put = (id: string, branch: string, role: string) =>
      owner.put(`/restaurant/staff/${id}`).send({
        branch_id: branch,
        role,
        job_title: role,
        working_days: [6, 7, 1, 2, 3],
        shift_start: '10:00',
        shift_end: '18:00',
        break_minutes: 30,
      });
    expect((await put(staff.cashier, branchA, 'cashier')).status).toBe(200);
    expect((await put(staff.waiter, branchA, 'waiter')).status).toBe(200);
    expect((await put(staff.kitchen, branchA, 'kitchen')).status).toBe(200);
    const last = await put(staff.cashierB, branchB, 'cashier');
    expect(last.status).toBe(200);
    const sara = (
      last.body.data as { employee_id: string; restaurant: { weekly_minutes: number } | null }[]
    ).find((s) => s.employee_id === staff.cashier);
    expect(sara?.restaurant?.weekly_minutes).toBe(5 * 450);
    const bad = await owner
      .put(`/restaurant/staff/${staff.cashier}`)
      .send({ branch_id: branchA, role: 'chef', working_days: [] });
    expect(bad.status).toBe(422);
    // Staff cannot change the team.
    expect(
      (
        await (await api(CASHIER))
          .put(`/restaurant/staff/${staff.waiter}`)
          .send({ branch_id: branchA, role: 'cashier', working_days: [] })
      ).status,
    ).toBe(403);

    const me = await (await api(KITCHEN)).get('/restaurant/me');
    expect(me.body.data.role).toBe('kitchen');
    expect(me.body.data.branch.id).toBe(branchA);
    expect(me.body.data.actions).toEqual([
      'kitchen.view',
      'kitchen.update',
      'stock.waste',
      'stock.batch',
    ]);
  });

  it('the owner adds tables with a default waiter', async () => {
    const owner = await api(OWNER);
    const t = await owner
      .post('/restaurant/tables')
      .send({ branch_id: branchA, label: 'T1', seats: 4, default_waiter_id: staff.waiter });
    expect(t.status).toBe(201);
    table1 =
      (t.body.data as { id: string; label: string }[]).find((x) => x.label === 'T1')?.id ?? '';
    await owner.post('/restaurant/tables').send({ branch_id: branchA, label: 'T2' });
    // A waiter of another branch cannot be a default waiter here.
    const wrong = await owner
      .post('/restaurant/tables')
      .send({ branch_id: branchB, label: 'B1', default_waiter_id: staff.waiter });
    expect(wrong.status).toBe(422);
    const listed = await (await api(WAITER)).get('/restaurant/tables');
    expect(listed.status).toBe(200);
    expect((listed.body.data as unknown[]).length).toBe(2);
    // Branch B's cashier sees only branch B, and naming branch A is a 404.
    const b = await api(CASHIER_B);
    expect((await b.get('/restaurant/tables')).body.data).toEqual([]);
    expect((await b.get(`/restaurant/tables?branch_id=${branchA}`)).status).toBe(404);
  });

  it('the owner builds the visual menu: categories, sizes, extras, photo', async () => {
    const owner = await api(OWNER);
    const cat = await owner.post('/restaurant/menu/categories').send({ name: 'Burgers' });
    expect(cat.status).toBe(201);
    const burgers = (cat.body.data.categories as { id: string; name: string }[])[0]?.id ?? '';
    const drinks = await owner.post('/restaurant/menu/categories').send({ name: 'Coffee' });
    const coffee =
      (drinks.body.data.categories as { id: string; name: string }[]).find(
        (c) => c.name === 'Coffee',
      )?.id ?? '';
    const item = await owner.post('/restaurant/menu/items').send({
      category_id: burgers,
      name: 'Classic burger',
      description: 'Beef, lettuce, tomato',
      price: '0.00',
      recipe: '180 g beef patty',
      prep_instructions: 'Toast the bun.\r\nThree minutes a side.',
      sizes: [
        { name: 'Single', price: '120.00' },
        { name: 'Double', price: '170.00' },
      ],
      options: [
        { kind: 'extra', name: 'Cheese', price: '15.00' },
        { kind: 'customization', name: 'No onion', price: '0.00' },
      ],
    });
    expect(item.status).toBe(201);
    burger = item.body.data.id as string;
    // Steps are written on several lines; anything invisible is still refused.
    expect(item.body.data.prep_instructions).toBe('Toast the bun.\nThree minutes a side.');
    const hidden = await owner
      .patch(`/restaurant/menu/items/${burger}`)
      .send({ prep_instructions: 'Toast\u202e' });
    expect(hidden.status).toBe(422);
    sizeLarge =
      (item.body.data.sizes as { id: string; name: string }[]).find((s) => s.name === 'Double')
        ?.id ?? '';
    extraCheese =
      (item.body.data.options as { id: string; name: string }[]).find((o) => o.name === 'Cheese')
        ?.id ?? '';
    noOnion =
      (item.body.data.options as { id: string; name: string }[]).find((o) => o.name === 'No onion')
        ?.id ?? '';
    const l = await owner
      .post('/restaurant/menu/items')
      .send({ category_id: coffee, name: 'Latte', price: '65.00' });
    latte = l.body.data.id as string;

    const photo = await owner
      .post(`/restaurant/menu/items/${burger}/image`)
      .attach('image', png(), { filename: 'b.png', contentType: 'image/png' });
    expect(photo.status).toBe(200);
    expect(photo.body.data.image_version).toBe(1);
    const svg = await owner
      .post(`/restaurant/menu/items/${latte}/image`)
      .attach('image', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
        filename: 'x.svg',
        contentType: 'image/svg+xml',
      });
    expect(svg.status).toBe(422);

    // The cashier reads the menu (and the photo), without the recipe.
    const cashier = await api(CASHIER);
    const menu = await cashier.get('/restaurant/menu');
    expect(menu.status).toBe(200);
    const seen = (menu.body.data.items as { id: string; recipe?: string }[]).find(
      (i) => i.id === burger,
    );
    expect(seen).toBeDefined();
    expect(seen && 'recipe' in seen).toBe(false);
    const img = await cashier.get(`/restaurant/menu/items/${burger}/image?v=1`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    // The kitchen does not read the menu, and nobody but the owner changes it.
    expect((await (await api(KITCHEN)).get('/restaurant/menu')).status).toBe(403);
    expect(
      (await cashier.patch(`/restaurant/menu/items/${burger}`).send({ price: '1.00' })).status,
    ).toBe(403);
  });
});

describe('restaurant — orders through the kitchen', () => {
  it('the cashier confirms a dine-in order; the server prices it; the kitchen hears it at once', async () => {
    app.get(RestaurantEvents).subscribe(CAFE, (event) => events.push(event));
    const cashier = await api(CASHIER);
    const body = {
      client_key: 'order-key-0001',
      type: 'dine_in',
      table_id: table1,
      notes: 'Birthday',
      items: [
        {
          menu_item_id: burger,
          size_id: sizeLarge,
          option_ids: [extraCheese, noOnion],
          quantity: 2,
          notes: 'well done',
        },
        { menu_item_id: latte, quantity: 1 },
      ],
    };
    const created = await cashier.post('/restaurant/orders').send(body);
    expect(created.status).toBe(201);
    const order = created.body.data;
    dineInOrder = order.id as string;
    expect(order.number).toBe(1);
    expect(order.status).toBe('new');
    expect(order.waiter.id).toBe(staff.waiter);
    // (170 + 15) × 2 + 65 = 435; service 12% = 52.20; tax 14% of 487.20 = 68.21
    expect(order.totals).toMatchObject({
      subtotal: '435.00',
      service: '52.20',
      tax: '68.21',
      total: '555.41',
    });
    expect(
      events.some(
        (e) => e.kind === 'created' && e.order_id === dineInOrder && e.branch_id === branchA,
      ),
    ).toBe(true);

    // A second tap with the same key returns the same order.
    const again = await cashier.post('/restaurant/orders').send(body);
    expect(again.status).toBe(201);
    expect(again.body.data.id).toBe(dineInOrder);
    const count = await withTenant(prisma, CAFE, (tx) => tx.restaurantOrder.count());
    expect(count).toBe(1);
  });

  it('refuses a missing size, a foreign option, and a discount above the subtotal', async () => {
    const cashier = await api(CASHIER);
    const noSize = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0002',
      type: 'takeaway',
      items: [{ menu_item_id: burger, quantity: 1 }],
    });
    expect(noSize.status).toBe(422);
    const foreign = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0003',
      type: 'takeaway',
      items: [{ menu_item_id: latte, option_ids: [extraCheese], quantity: 1 }],
    });
    expect(foreign.status).toBe(422);
    const discount = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0004',
      type: 'takeaway',
      discount: '100.00',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    expect(discount.status).toBe(422);
    const delivery = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0005',
      type: 'delivery',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    expect(delivery.status).toBe(422);
  });

  it('kitchen sees the order without any prices, and cannot create or cancel', async () => {
    const kitchen = await api(KITCHEN);
    const list = await kitchen.get('/restaurant/orders?view=kitchen');
    expect(list.status).toBe(200);
    const order = (list.body.data as Record<string, unknown>[])[0] as Record<string, unknown>;
    expect(order.id).toBe(dineInOrder);
    expect(order.totals).toBeUndefined();
    const line = (order.items as Record<string, unknown>[])[0] as Record<string, unknown>;
    expect(line.unit_price).toBeUndefined();
    expect(line.size_name).toBe('Double');
    expect((line.options as { name: string; price?: string }[]).map((o) => o.name)).toEqual([
      'Cheese',
      'No onion',
    ]);
    expect((line.options as { price?: string }[])[0]?.price).toBeUndefined();
    expect(line.notes).toBe('well done');
    expect(
      (
        await kitchen.post('/restaurant/orders').send({
          client_key: 'kitchen-key-01',
          type: 'takeaway',
          items: [{ menu_item_id: latte, quantity: 1 }],
        })
      ).status,
    ).toBe(403);
    expect(
      (await kitchen.post(`/restaurant/orders/${dineInOrder}/cancel`).send({ reason: 'no' }))
        .status,
    ).toBe(403);
  });

  it('a waiter cannot skip the kitchen; the kitchen moves the order; Done reaches the waiter', async () => {
    const waiter = await api(WAITER);
    const early = await waiter
      .post(`/restaurant/orders/${dineInOrder}/status`)
      .send({ status: 'served' });
    expect(early.status).toBe(409);
    const kitchen = await api(KITCHEN);
    expect(
      (await kitchen.post(`/restaurant/orders/${dineInOrder}/status`).send({ status: 'preparing' }))
        .status,
    ).toBe(200);
    events.length = 0;
    const done = await kitchen
      .post(`/restaurant/orders/${dineInOrder}/status`)
      .send({ status: 'ready' });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('ready');
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'status',
        status: 'ready',
        type: 'dine_in',
        waiter_id: staff.waiter,
      }),
    ]);
    // The kitchen cannot hand it over itself.
    expect(
      (await kitchen.post(`/restaurant/orders/${dineInOrder}/status`).send({ status: 'served' }))
        .status,
    ).toBe(403);

    const ready = await waiter.get('/restaurant/orders?view=waiter');
    expect(
      (ready.body.data as { id: string; status: string }[]).find((o) => o.id === dineInOrder)
        ?.status,
    ).toBe('ready');
    const served = await waiter
      .post(`/restaurant/orders/${dineInOrder}/status`)
      .send({ status: 'served' });
    expect(served.status).toBe(200);
    expect(served.body.data.status).toBe('served');
    expect((served.body.data.history as { to: string }[]).map((h) => h.to)).toEqual([
      'new',
      'preparing',
      'ready',
      'served',
    ]);
    // Served is final: no further move.
    expect(
      (await kitchen.post(`/restaurant/orders/${dineInOrder}/status`).send({ status: 'preparing' }))
        .status,
    ).toBe(409);
  });

  it('a take-away order goes to the pickup counter, not to the waiter', async () => {
    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0010',
      type: 'takeaway',
      customer_name: 'Ahmed',
      items: [{ menu_item_id: latte, quantity: 2 }],
    });
    expect(created.status).toBe(201);
    takeawayOrder = created.body.data.id as string;
    expect(created.body.data.number).toBe(2);
    expect(created.body.data.totals.service).toBe('0.00');
    const waiter = await api(WAITER);
    expect((await waiter.get(`/restaurant/orders/${takeawayOrder}`)).status).toBe(404);
    expect(
      ((await waiter.get('/restaurant/orders?view=waiter')).body.data as { id: string }[]).some(
        (o) => o.id === takeawayOrder,
      ),
    ).toBe(false);

    await (await api(KITCHEN))
      .post(`/restaurant/orders/${takeawayOrder}/status`)
      .send({ status: 'ready' });
    const pickup = await cashier.get('/restaurant/orders?view=pickup');
    expect(
      (pickup.body.data as { id: string; status: string }[]).find((o) => o.id === takeawayOrder)
        ?.status,
    ).toBe('ready');
    const handed = await cashier
      .post(`/restaurant/orders/${takeawayOrder}/status`)
      .send({ status: 'picked_up' });
    expect(handed.status).toBe(200);
    expect(handed.body.data.status).toBe('picked_up');
  });

  it('the cashier cancels an unfinished order with a reason; a finished one cannot be cancelled', async () => {
    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-0020',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    const id = created.body.data.id as string;
    const cancelled = await cashier
      .post(`/restaurant/orders/${id}/cancel`)
      .send({ reason: 'Customer left' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    expect(cancelled.body.data.cancel_reason).toBe('Customer left');
    expect(
      (
        await cashier
          .post(`/restaurant/orders/${takeawayOrder}/cancel`)
          .send({ reason: 'Too late' })
      ).status,
    ).toBe(409);
  });

  it('branches and companies are isolated', async () => {
    const b = await api(CASHIER_B);
    expect((await b.get(`/restaurant/orders/${dineInOrder}`)).status).toBe(404);
    expect((await b.get('/restaurant/orders?view=active')).body.data).toEqual([]);
    expect(
      (await b.post(`/restaurant/orders/${dineInOrder}/status`).send({ status: 'served' })).status,
    ).toBe(404);
    // Branch B numbers its own orders from 1.
    const own = await b.post('/restaurant/orders').send({
      client_key: 'order-key-b001',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    expect(own.status).toBe(201);
    expect(own.body.data.number).toBe(1);
    expect(own.body.data.branch.id).toBe(branchB);

    const other = await api(OWNER_OTHER);
    expect((await other.get(`/restaurant/orders/${dineInOrder}`)).status).toBe(404);
    expect((await other.get('/restaurant/branches')).body.data).toEqual([]);
    expect((await other.get(`/restaurant/menu/items/${burger}/image`)).status).toBe(404);
  });

  it('the owner sees every branch, history and prices; changes are audited', async () => {
    const owner = await api(OWNER);
    const history = await owner.get(`/restaurant/orders?view=history&branch_id=${branchA}`);
    expect(history.status).toBe(200);
    expect((history.body.data as { status: string }[]).map((o) => o.status).sort()).toEqual([
      'cancelled',
      'picked_up',
      'served',
    ]);
    // With two branches, the owner must say which one.
    expect((await owner.get('/restaurant/orders?view=active')).status).toBe(422);
    const audits = await withTenant(prisma, CAFE, (tx) =>
      tx.auditLog.findMany({ where: { entityType: 'restaurant_order' }, select: { action: true } }),
    );
    const actions = audits.map((a) => a.action);
    expect(actions).toContain('RESTAURANT_ORDER_CREATED');
    expect(actions).toContain('RESTAURANT_ORDER_STATUS_CHANGED');
    expect(actions).toContain('RESTAURANT_ORDER_CANCELLED');
  });

  it('the live stream delivers a new order to the kitchen screen', async () => {
    await api(KITCHEN);
    const token = tokens.get(KITCHEN.email) as string;
    const address = (app.getHttpServer() as { address(): { port: number } }).address();
    const received: string[] = [];
    const stream = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port: address.port,
          path: `/${API_PREFIX}/restaurant/stream`,
          headers: { Authorization: `Bearer ${token}` },
        },
        resolve,
      );
      req.on('error', reject);
    });
    expect(stream.statusCode).toBe(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => received.push(chunk));
    await new Promise((r) => setTimeout(r, 100));
    expect(received.join('')).toContain('event: ready');
    const created = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: 'order-key-live1',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    await new Promise((r) => setTimeout(r, 100));
    const text = received.join('');
    expect(text).toContain('event: order');
    expect(text).toContain(created.body.data.id as string);
    // An event never carries prices, items or customers.
    expect(text).not.toContain('65.00');
    stream.destroy();
  });

  it('the live stream opens for a staff screen and refuses another branch', async () => {
    const b = await api(CASHIER_B);
    expect((await b.get(`/restaurant/stream?branch_id=${branchA}`)).status).toBe(404);
    expect((await (await api(OWNER_SHOP)).get('/restaurant/stream')).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Phase R2 — recipes, cost and stock
// ---------------------------------------------------------------------------

let kitchenStore = '';
const ingredient = { coffee: '', milk: '', beef: '' };

async function stockOf(productId: string, warehouseId: string): Promise<string> {
  const row = await withTenant(prisma, CAFE, (tx) =>
    tx.productStock.findFirst({ where: { productId, warehouseId }, select: { quantity: true } }),
  );
  return row ? row.quantity.toString() : '0';
}

describe('restaurant — recipes, cost and stock (phase R2)', () => {
  it('the owner writes a recipe from inventory products and sees its cost and margin', async () => {
    const owner = await api(OWNER);
    const store = await owner
      .post('/warehouses')
      .send({ name_ar: 'مخزن المطبخ', name_en: 'Kitchen store', type: 'branch' });
    expect(store.status).toBe(201);
    kitchenStore = store.body.data.id as string;
    for (const [key, sku, unit, cost, qty] of [
      ['coffee', 'ING-COF', 'kg', '900.00', '10'],
      ['milk', 'ING-MLK', 'litre', '42.50', '20'],
      ['beef', 'ING-BEF', 'kg', '400.00', '5'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: key,
        name_en: key,
        sku,
        unit,
        cost_price: cost,
        initial_stock: { warehouse_id: kitchenStore, quantity: qty, unit_cost: cost },
      });
      expect(r.status).toBe(201);
      ingredient[key] = r.body.data.id as string;
    }

    const saved = await owner.put(`/restaurant/menu/items/${latte}/recipe`).send({
      lines: [
        { product_id: ingredient.coffee, quantity: '0.018' },
        { product_id: ingredient.milk, quantity: '0.200' },
      ],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.lines).toHaveLength(2);
    // 0.018 × 900 + 0.200 × 42.50 = 16.20 + 8.50
    expect(saved.body.data.costs).toEqual([
      { size_id: null, size_name: null, price: '65.00', cost: '24.70', margin_percent: '62.0' },
    ]);
    const read = await owner.get(`/restaurant/menu/items/${latte}/recipe`);
    expect(read.body.data.lines[0]).toMatchObject({
      size_id: null,
      quantity: '0.018',
      unit_cost: '900.00',
      cost: '16.20',
      product: { id: ingredient.coffee, unit: 'kg' },
    });
    // Only the owner reads or writes recipes.
    expect((await (await api(CASHIER)).get(`/restaurant/menu/items/${latte}/recipe`)).status).toBe(
      403,
    );
  });

  it('refuses a foreign size, a repeated product, an unknown product and a zero quantity', async () => {
    const owner = await api(OWNER);
    const put = (lines: unknown[]) =>
      owner.put(`/restaurant/menu/items/${latte}/recipe`).send({ lines });
    expect(
      (await put([{ product_id: ingredient.milk, size_id: sizeLarge, quantity: '1' }])).body.error
        .fields['lines.0.size_id'],
    ).toContain('invalid');
    expect(
      (
        await put([
          { product_id: ingredient.milk, quantity: '1' },
          { product_id: ingredient.milk, quantity: '2' },
        ])
      ).body.error.fields['lines.1.product_id'],
    ).toContain('already_taken');
    expect(
      (await put([{ product_id: generateId(), quantity: '1' }])).body.error.fields[
        'lines.0.product_id'
      ],
    ).toContain('not_found');
    expect((await put([{ product_id: ingredient.milk, quantity: '0' }])).status).toBe(422);
    // Nothing was changed by the refused attempts.
    const still = await owner.get(`/restaurant/menu/items/${latte}/recipe`);
    expect(still.body.data.lines).toHaveLength(2);
  });

  it('a size can have its own recipe, and keeps it when the item is edited', async () => {
    const owner = await api(OWNER);
    const saved = await owner.put(`/restaurant/menu/items/${burger}/recipe`).send({
      lines: [
        { product_id: ingredient.beef, quantity: '0.150' },
        { product_id: ingredient.beef, size_id: sizeLarge, quantity: '0.300' },
      ],
    });
    expect(saved.status).toBe(200);
    const costs = saved.body.data.costs as { size_name: string; cost: string }[];
    expect(costs.map((c) => [c.size_name, c.cost])).toEqual([
      ['Single', '60.00'],
      ['Double', '120.00'],
    ]);
    // A price change re-sends the sizes; the Double keeps its id and its recipe.
    const edited = await owner.patch(`/restaurant/menu/items/${burger}`).send({
      sizes: [
        { name: 'Single', price: '125.00' },
        { name: 'Double', price: '175.00' },
      ],
    });
    expect(edited.status).toBe(200);
    expect(
      (edited.body.data.sizes as { id: string; name: string }[]).find((s) => s.name === 'Double')
        ?.id,
    ).toBe(sizeLarge);
    const after = await owner.get(`/restaurant/menu/items/${burger}/recipe`);
    expect(after.body.data.lines).toHaveLength(2);
    expect(
      (after.body.data.costs as { size_name: string; margin_percent: string }[]).find(
        (c) => c.size_name === 'Double',
      )?.margin_percent,
    ).toBe('31.4');
  });

  it('a confirmed order takes its ingredients out of the branch warehouse and keeps its cost', async () => {
    const owner = await api(OWNER);
    const linked = await owner
      .patch(`/restaurant/branches/${branchA}`)
      .send({ warehouse_id: kitchenStore });
    expect(linked.status).toBe(200);
    expect(
      (linked.body.data as { id: string; warehouse_id: string | null }[]).find(
        (b) => b.id === branchA,
      )?.warehouse_id,
    ).toBe(kitchenStore);

    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-r2-01',
      type: 'takeaway',
      items: [
        { menu_item_id: latte, quantity: 2 },
        { menu_item_id: burger, size_id: sizeLarge, quantity: 1 },
      ],
    });
    expect(created.status).toBe(201);
    // The cashier sees prices, never what the dishes cost.
    expect(created.body.data.totals.total).toBeDefined();
    expect('cost' in created.body.data.totals).toBe(false);
    const id = created.body.data.id as string;
    // 2 × 24.70 + 1 × 120.00
    expect((await owner.get(`/restaurant/orders/${id}`)).body.data.totals.cost).toBe('169.40');
    expect(await stockOf(ingredient.coffee, kitchenStore)).toBe('9.964');
    expect(await stockOf(ingredient.milk, kitchenStore)).toBe('19.6');
    expect(await stockOf(ingredient.beef, kitchenStore)).toBe('4.7');
    const movements = await withTenant(prisma, CAFE, (tx) =>
      tx.stockMovement.findMany({ where: { referenceId: id }, orderBy: { sequence: 'asc' } }),
    );
    expect(movements.map((m) => [m.type, m.referenceType])).toEqual([
      ['sale', 'restaurant_order'],
      ['sale', 'restaurant_order'],
      ['sale', 'restaurant_order'],
    ]);
    const lines = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrderItem.findMany({ where: { orderId: id }, orderBy: { sortOrder: 'asc' } }),
    );
    expect(lines.map((l) => l.cost?.toString())).toEqual(['49.4', '120']);

    // The repeated tap is the same order and deducts nothing again.
    const again = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-r2-01',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 2 }],
    });
    expect(again.body.data.id).toBe(id);
    expect(await stockOf(ingredient.coffee, kitchenStore)).toBe('9.964');

    // Cancelled before the kitchen started: everything goes back.
    const cancelled = await cashier
      .post(`/restaurant/orders/${id}/cancel`)
      .send({ reason: 'Changed mind' });
    expect(cancelled.status).toBe(200);
    expect(await stockOf(ingredient.coffee, kitchenStore)).toBe('10');
    expect(await stockOf(ingredient.milk, kitchenStore)).toBe('20');
    expect(await stockOf(ingredient.beef, kitchenStore)).toBe('5');
    const order = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrder.findUniqueOrThrow({ where: { id } }),
    );
    expect(order.stockRestoredAt).not.toBeNull();
  });

  it('once the kitchen has started, a cancelled order stays deducted', async () => {
    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-r2-02',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    const id = created.body.data.id as string;
    const started = await (await api(KITCHEN))
      .post(`/restaurant/orders/${id}/status`)
      .send({ status: 'preparing' });
    expect(started.status).toBe(200);
    await cashier.post(`/restaurant/orders/${id}/cancel`).send({ reason: 'Burnt' });
    expect(await stockOf(ingredient.coffee, kitchenStore)).toBe('9.982');
    const restored = await withTenant(prisma, CAFE, (tx) =>
      tx.stockMovement.count({ where: { referenceId: id, type: 'return' } }),
    );
    expect(restored).toBe(0);
  });

  it('without negative stock allowed, a short ingredient refuses the order and nothing is saved', async () => {
    const before = await withTenant(prisma, CAFE, (tx) => tx.restaurantOrder.count());
    const short = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: 'order-key-r2-03',
      type: 'takeaway',
      items: [{ menu_item_id: burger, size_id: sizeLarge, quantity: 20 }],
    });
    expect(short.status).toBe(422);
    expect(short.body.error.code).toBe('STOCK_INSUFFICIENT');
    expect(short.body.error.fields.product_id).toEqual([ingredient.beef]);
    expect(short.body.error.fields.product_name_en).toEqual(['beef']);
    expect(short.body.error.fields.available).toEqual(['5.000']);
    expect(await withTenant(prisma, CAFE, (tx) => tx.restaurantOrder.count())).toBe(before);
    expect(await stockOf(ingredient.beef, kitchenStore)).toBe('5');
  });

  it('a branch without a warehouse records the cost but moves no stock', async () => {
    const created = await (await api(CASHIER_B)).post('/restaurant/orders').send({
      client_key: 'order-key-r2-04',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    expect((await (await api(OWNER)).get(`/restaurant/orders/${id}`)).body.data.totals.cost).toBe(
      '24.70',
    );
    const moved = await withTenant(prisma, CAFE, (tx) =>
      tx.stockMovement.count({ where: { referenceId: id } }),
    );
    expect(moved).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Phase R3 — payment methods, cashier shifts, payments, refunds, reasons
// ---------------------------------------------------------------------------

const methodIds = { cash: '', card: '' };
let cashierShift = '';
let paidOrder = '';
let paidTotal = '';
let refundReason = '';

const amount = (value: string): Decimal => Decimal.parse(value, 2);

describe('restaurant — payments and cashier shifts (phase R3)', () => {
  it('starts every company with Cash; the owner adds more, staff only read', async () => {
    const cashier = await api(CASHIER);
    const first = await cashier.get('/restaurant/payment-methods');
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual([
      // The company works in Arabic, so its first method is named in Arabic.
      { id: expect.any(String), name: 'نقدي', kind: 'cash', active: true },
    ]);
    methodIds.cash = first.body.data[0].id as string;

    const owner = await api(OWNER);
    const added = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Card', kind: 'card' });
    expect(added.status).toBe(201);
    methodIds.card = (added.body.data as { id: string; name: string }[]).find(
      (m) => m.name === 'Card',
    )?.id as string;
    // Names are unique whatever their case.
    const twice = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'card', kind: 'other' });
    expect(twice.body.error.fields.name).toContain('already_taken');
    // The last active method cannot be switched off… but one of two can.
    const wallet = await owner
      .post('/restaurant/payment-methods')
      .send({ name: 'Wallet', kind: 'other' });
    const walletId = (wallet.body.data as { id: string; name: string }[]).find(
      (m) => m.name === 'Wallet',
    )?.id as string;
    const off = await owner
      .patch(`/restaurant/payment-methods/${walletId}`)
      .send({ active: false });
    expect(off.status).toBe(200);
    // Staff see only active methods; nobody but the owner changes them.
    expect(
      ((await cashier.get('/restaurant/payment-methods')).body.data as { name: string }[]).map(
        (m) => m.name,
      ),
    ).toEqual(['نقدي', 'Card']);
    expect(
      (await cashier.post('/restaurant/payment-methods').send({ name: 'X', kind: 'cash' })).status,
    ).toBe(403);
    expect((await (await api(KITCHEN)).get('/restaurant/payment-methods')).status).toBe(403);
  });

  it('money moves only through an open shift, one per person', async () => {
    const cashier = await api(CASHIER);
    const order = await cashier.post('/restaurant/orders').send({
      client_key: 'order-key-r3-01',
      type: 'takeaway',
      items: [
        { menu_item_id: latte, quantity: 2 },
        { menu_item_id: burger, size_id: sizeLarge, quantity: 1 },
      ],
    });
    expect(order.status).toBe(201);
    paidOrder = order.body.data.id as string;
    paidTotal = order.body.data.totals.total as string;
    expect(order.body.data.payment).toMatchObject({ status: 'unpaid', due: paidTotal, lines: [] });

    const early = await cashier.post(`/restaurant/orders/${paidOrder}/payments`).send({
      client_key: 'pay-key-r3-00',
      method_id: methodIds.cash,
      amount: '10.00',
    });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('SHIFT_REQUIRED');

    expect((await cashier.get('/restaurant/shifts/current')).body.data).toBeNull();
    const opened = await cashier.post('/restaurant/shifts').send({ opening_cash: '500.00' });
    expect(opened.status).toBe(201);
    cashierShift = opened.body.data.id as string;
    expect(opened.body.data).toMatchObject({
      opening_cash: '500.00',
      expected_cash: '500.00',
      closed_at: null,
      branch: { id: branchA },
    });
    const again = await cashier.post('/restaurant/shifts').send({ opening_cash: '0.00' });
    expect(again.body.error.code).toBe('SHIFT_ALREADY_OPEN');
    expect((await cashier.get('/restaurant/shifts/current')).body.data.id).toBe(cashierShift);
  });

  it('takes a split payment, never more than is due, and a repeated tap only once', async () => {
    const cashier = await api(CASHIER);
    const pay = (key: string, method: string, value: string) =>
      cashier
        .post(`/restaurant/orders/${paidOrder}/payments`)
        .send({ client_key: key, method_id: method, amount: value });

    const cash = await pay('pay-key-r3-01', methodIds.cash, '100.00');
    expect(cash.status).toBe(200);
    const due = amount(paidTotal).subtract(amount('100.00')).toString();
    expect(cash.body.data.payment).toMatchObject({ status: 'partial', paid: '100.00', due });
    // The same tap again changes nothing.
    expect((await pay('pay-key-r3-01', methodIds.cash, '100.00')).body.data.payment.paid).toBe(
      '100.00',
    );
    // More than is due is refused.
    const over = await pay(
      'pay-key-r3-02',
      methodIds.card,
      amount(due).add(amount('0.01')).toString(),
    );
    expect(over.status).toBe(422);
    expect(over.body.error.fields.amount).toContain('too_large');

    const card = await pay('pay-key-r3-03', methodIds.card, due);
    expect(card.body.data.payment).toMatchObject({ status: 'paid', due: '0.00', paid: paidTotal });
    expect(card.body.data.payment.lines.map((l: { method: string }) => l.method)).toEqual([
      'نقدي',
      'Card',
    ]);
    const row = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrder.findUniqueOrThrow({ where: { id: paidOrder } }),
    );
    expect(row.paidAt).not.toBeNull();

    // The kitchen takes no money; another branch's cashier cannot see the order.
    expect(
      (
        await (await api(KITCHEN))
          .post(`/restaurant/orders/${paidOrder}/payments`)
          .send({ client_key: 'pay-key-r3-04', method_id: methodIds.cash, amount: '1.00' })
      ).status,
    ).toBe(403);
  });

  it('refunds with a reason, no more than the method took, and a paid order is refunded before it is cancelled', async () => {
    const owner = await api(OWNER);
    const reason = await owner
      .post('/restaurant/reasons')
      .send({ kind: 'refund', name: 'Wrong item' });
    expect(reason.status).toBe(201);
    refundReason = (reason.body.data as { id: string; name: string }[]).find(
      (r) => r.name === 'Wrong item',
    )?.id as string;
    await owner.post('/restaurant/reasons').send({ kind: 'cancel', name: 'Customer left' });

    const cashier = await api(CASHIER);
    // Staff read the active reasons for their screens.
    const listed = await cashier.get('/restaurant/reasons?kind=refund');
    expect(listed.body.data.map((r: { name: string }) => r.name)).toEqual(['Wrong item']);

    const refund = (key: string, body: Record<string, unknown>) =>
      cashier.post(`/restaurant/orders/${paidOrder}/refunds`).send({ client_key: key, ...body });

    const tooMuch = await refund('refund-key-r3-01', {
      method_id: methodIds.cash,
      amount: '100.01',
      reason_id: refundReason,
    });
    expect(tooMuch.body.error.fields.amount).toContain('too_large');
    const noReason = await refund('refund-key-r3-02', {
      method_id: methodIds.cash,
      amount: '10.00',
    });
    expect(noReason.body.error.fields.note).toContain('required');

    const part = await refund('refund-key-r3-03', {
      method_id: methodIds.cash,
      amount: '20.00',
      reason_id: refundReason,
      note: 'Latte instead of tea',
    });
    expect(part.status).toBe(200);
    // A refund never makes the customer owe the money again.
    expect(part.body.data.payment).toMatchObject({
      status: 'partially_refunded',
      refunded: '20.00',
      due: '0.00',
    });
    expect(part.body.data.payment.lines[2]).toMatchObject({
      type: 'refund',
      amount: '-20.00',
      reason: 'Wrong item — Latte instead of tea',
    });

    // Money is still held: cancelling is refused until it is given back.
    const held = await cashier
      .post(`/restaurant/orders/${paidOrder}/cancel`)
      .send({ reason: 'Customer left' });
    expect(held.status).toBe(409);
    expect(held.body.error.code).toBe('ORDER_HAS_PAYMENTS');

    const cardPaid = amount(paidTotal).subtract(amount('100.00')).toString();
    await refund('refund-key-r3-04', {
      method_id: methodIds.cash,
      amount: '80.00',
      note: 'Order cancelled',
    });
    const last = await refund('refund-key-r3-05', {
      method_id: methodIds.card,
      amount: cardPaid,
      note: 'Order cancelled',
    });
    expect(last.body.data.payment.status).toBe('refunded');

    const cancelReason = (
      (await cashier.get('/restaurant/reasons?kind=cancel')).body.data as { id: string }[]
    )[0]?.id;
    const cancelled = await cashier
      .post(`/restaurant/orders/${paidOrder}/cancel`)
      .send({ reason_id: cancelReason });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.cancel_reason).toBe('Customer left');
  });

  it('closing a shift compares the counted drawer with what it should hold', async () => {
    const cashier = await api(CASHIER);
    const current = (await cashier.get('/restaurant/shifts/current')).body.data;
    // 500 opening + 100 cash taken − 20 − 80 cash given back
    expect(current.expected_cash).toBe('500.00');
    expect(current.totals).toMatchObject({ refunds: amount(paidTotal).toString(), orders: 1 });
    const byMethod = current.by_method as { name: string; net: string }[];
    expect(byMethod.map((m) => [m.name, m.net])).toEqual([
      ['نقدي', '0.00'],
      ['Card', '0.00'],
    ]);

    // Another cashier cannot close it; the cashier can.
    expect(
      (
        await (await api(CASHIER_B)).post(`/restaurant/shifts/${cashierShift}/close`).send({
          counted_cash: '0.00',
        })
      ).status,
    ).toBe(404);
    const closed = await cashier
      .post(`/restaurant/shifts/${cashierShift}/close`)
      .send({ counted_cash: '495.50', note: 'Short on change' });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({
      expected_cash: '500.00',
      counted_cash: '495.50',
      difference: '-4.50',
      close_note: 'Short on change',
    });
    expect((await cashier.get('/restaurant/shifts/current')).body.data).toBeNull();
    // Closed means closed.
    expect(
      (
        await cashier
          .post(`/restaurant/shifts/${cashierShift}/close`)
          .send({ counted_cash: '1.00' })
      ).status,
    ).toBe(409);

    // The owner sees every shift; a cashier does not list them.
    const list = await (await api(OWNER)).get('/restaurant/shifts');
    expect(list.body.data.map((s: { id: string }) => s.id)).toContain(cashierShift);
    expect((await cashier.get('/restaurant/shifts')).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Discounts, tables, bills by item, e-receipts
// ---------------------------------------------------------------------------

describe('restaurant — discount control', () => {
  const SUPERVISOR = { email: 'super@cafe.test', password: 'supervisor-password-2026' };
  let discountReason = '';
  let supervisorUser = '';

  const order = (key: string, extra: Record<string, unknown>) => ({
    client_key: key,
    type: 'takeaway',
    items: [{ menu_item_id: latte, quantity: 2 }],
    ...extra,
  });

  it('a discount always says why', async () => {
    const owner = await api(OWNER);
    const listed = await owner
      .post('/restaurant/reasons')
      .send({ kind: 'discount', name: 'Friend of the house' });
    expect(listed.status).toBe(201);
    discountReason = (listed.body.data as { id: string; name: string }[]).find(
      (r) => r.name === 'Friend of the house',
    )?.id as string;

    const cashier = await api(CASHIER);
    const silent = await cashier
      .post('/restaurant/orders')
      .send(order('disc-key-0001', { discount: '10.00' }));
    expect(silent.status).toBe(422);
    expect(silent.body.error.fields.discount_note).toContain('required');
    // A cancel or refund reason is not a discount reason.
    const wrong = await cashier
      .post('/restaurant/orders')
      .send(order('disc-key-0002', { discount: '10.00', discount_reason_id: refundReason }));
    expect(wrong.body.error.fields.reason_id).toContain('not_found');

    const given = await cashier.post('/restaurant/orders').send(
      order('disc-key-0003', {
        discount: '10.00',
        discount_reason_id: discountReason,
        discount_note: 'regular',
      }),
    );
    expect(given.status).toBe(201);
    expect(given.body.data.totals).toMatchObject({
      discount: '10.00',
      discount_reason: 'Friend of the house — regular',
    });
    // The kitchen still sees no money, discount included.
    const seen = await (await api(KITCHEN)).get(`/restaurant/orders/${given.body.data.id}`);
    expect(seen.body.data).not.toHaveProperty('totals');
    expect(JSON.stringify(seen.body.data)).not.toContain('Friend of the house');
  });

  it('above the limit a supervisor of the branch approves by PIN; the limit is the owner’s', async () => {
    const owner = await api(OWNER);
    expect(
      (await (await api(CASHIER)).put('/restaurant/cafe/settings').send({ discount_limit: '100' }))
        .status,
    ).toBe(403);
    const limited = await owner.put('/restaurant/cafe/settings').send({ discount_limit: '10.00' });
    expect(limited.status).toBe(200);
    expect(limited.body.data.discount_limit).toBe('10.00');

    const supervisor = await hire('Mona', SUPERVISOR, 'S-1');
    expect(
      (
        await owner
          .put(`/restaurant/staff/${supervisor}`)
          .send({ branch_id: branchA, role: 'supervisor', working_days: [1] })
      ).status,
    ).toBe(200);
    // Only who may approve can hold a PIN, and only with their password.
    const pin = { pin: '4821', password: CASHIER.password };
    expect((await (await api(CASHIER)).put('/restaurant/pin').send(pin)).status).toBe(403);
    const mona = await api(SUPERVISOR);
    expect((await mona.put('/restaurant/pin').send(pin)).status).toBe(422);
    expect(
      (await mona.put('/restaurant/pin').send({ pin: '4821', password: SUPERVISOR.password }))
        .status,
    ).toBe(200);

    const cashier = await api(CASHIER);
    const me = (await cashier.get('/restaurant/me')).body.data;
    expect(me.approvers).toEqual([
      { user_id: expect.any(String), name: 'Mona Cafe', branch_id: branchA },
    ]);
    supervisorUser = me.approvers[0].user_id as string;

    // 2 lattes are 130: 13.00 is the limit exactly, a piaster more is above it.
    const body = (key: string, discount: string, approval?: unknown) =>
      order(key, {
        discount,
        discount_reason_id: discountReason,
        ...(approval ? { approval } : {}),
      });
    const send = (b: object) => cashier.post('/restaurant/orders').send(b);
    expect((await send(body('disc-key-0010', '13.00'))).status).toBe(201);
    const over = await send(body('disc-key-0011', '13.01'));
    expect(over.status).toBe(422);
    expect(over.body.error.fields.approval).toContain('required');
    const guess = await send(
      body('disc-key-0011', '50.00', { user_id: supervisorUser, pin: '0000' }),
    );
    expect(guess.body.error.fields.approval).toContain('invalid');
    const ok = await send(body('disc-key-0011', '50.00', { user_id: supervisorUser, pin: '4821' }));
    expect(ok.status).toBe(201);
    const row = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrder.findUniqueOrThrow({ where: { id: ok.body.data.id as string } }),
    );
    expect(row.discountApprovedBy).toBe(supervisorUser);

    // The supervisor works the till too, and needs no PIN there.
    const own = await mona.post('/restaurant/orders').send(body('disc-key-0012', '60.00'));
    expect(own.status).toBe(201);
  });

  it('five wrong PINs lock it, even for the right one; the supervisor of another branch has no say', async () => {
    const cashier = await api(CASHIER);
    const attempt = (key: string, pin: string) =>
      cashier.post('/restaurant/orders').send(
        order(key, {
          discount: '50.00',
          discount_reason_id: discountReason,
          approval: { user_id: supervisorUser, pin },
        }),
      );
    redis.reset();
    for (let i = 0; i < 5; i += 1)
      expect((await attempt(`disc-lock-000${String(i)}`, '9999')).status).toBe(422);
    const locked = await attempt('disc-lock-0006', '4821');
    expect(locked.body.error.fields.approval).toContain('locked');
    redis.reset();

    const other = await (await api(CASHIER_B)).post('/restaurant/orders').send(
      order('disc-lock-0007', {
        discount: '50.00',
        discount_reason_id: discountReason,
        approval: { user_id: supervisorUser, pin: '4821' },
      }),
    );
    expect(other.body.error.fields.approval).toContain('invalid');
    await (await api(OWNER)).put('/restaurant/cafe/settings').send({ discount_limit: null });
  });
});

describe('restaurant — moving and merging tables', () => {
  let table2 = '';
  const seat = async (key: string, table: string, quantity = 1): Promise<string> => {
    const created = await (await api(CASHIER)).post('/restaurant/orders').send({
      client_key: key,
      type: 'dine_in',
      table_id: table,
      items: [{ menu_item_id: latte, quantity }],
    });
    if (created.status !== 201) throw new Error(JSON.stringify(created.body));
    return created.body.data.id as string;
  };

  it('an order follows its guests to another table of the branch', async () => {
    const cashier = await api(CASHIER);
    const tables = (await cashier.get('/restaurant/tables')).body.data as {
      id: string;
      label: string;
    }[];
    table2 = tables.find((t) => t.label === 'T2')?.id ?? '';
    const id = await seat('move-key-0001', table1);
    const moved = await cashier.patch(`/restaurant/orders/${id}/table`).send({ table_id: table2 });
    expect(moved.status).toBe(200);
    expect(moved.body.data.table.label).toBe('T2');
    expect(
      (await (await api(WAITER)).patch(`/restaurant/orders/${id}/table`).send({ table_id: table1 }))
        .status,
    ).toBe(403);
    expect(
      (
        await (await api(CASHIER_B))
          .patch(`/restaurant/orders/${id}/table`)
          .send({ table_id: table1 })
      ).status,
    ).toBe(404);
    // A take-away order has no table to move.
    const bag = await cashier.post('/restaurant/orders').send({
      client_key: 'move-key-0002',
      type: 'takeaway',
      items: [{ menu_item_id: latte, quantity: 1 }],
    });
    expect(
      (
        await cashier
          .patch(`/restaurant/orders/${bag.body.data.id}/table`)
          .send({ table_id: table2 })
      ).status,
    ).toBe(409);
  });

  it('two tables become one bill, priced again; the other order closes pointing at it', async () => {
    const cashier = await api(CASHIER);
    const a = await seat('merge-key-0001', table1, 1);
    const b = await seat('merge-key-0002', table2, 3);
    const merged = await cashier.post(`/restaurant/orders/${a}/merge`).send({ order_id: b });
    expect(merged.status).toBe(200);
    // 4 × 65 = 260; service 12% = 31.20; VAT 14% of 291.20 = 40.77
    expect(merged.body.data.totals).toMatchObject({
      subtotal: '260.00',
      service: '31.20',
      tax: '40.77',
      total: '331.97',
    });
    expect((merged.body.data.items as unknown[]).length).toBe(2);
    const source = (await cashier.get(`/restaurant/orders/${b}`)).body.data;
    expect(source).toMatchObject({ status: 'cancelled', merged_into: { id: a }, items: [] });
    // It cannot join twice.
    expect((await cashier.post(`/restaurant/orders/${a}/merge`).send({ order_id: b })).status).toBe(
      422,
    );

    // The report counts one sale of 260 and nothing cancelled for it.
    const cancelled = await withTenant(prisma, CAFE, (tx) =>
      tx.restaurantOrder.count({
        where: { status: 'cancelled', mergedIntoId: null, branchId: branchA },
      }),
    );
    const report = await (await api(OWNER)).get(`/restaurant/sales?branch_id=${branchA}`);
    expect(report.status).toBe(200);
    expect(report.body.data.totals.cancelled_orders).toBe(cancelled);
  });

  it('a table still cooking does not join one already served, nor a paid bill', async () => {
    const cashier = await api(CASHIER);
    const kitchen = await api(KITCHEN);
    const a = await seat('merge-key-0010', table1);
    const b = await seat('merge-key-0011', table2);
    await kitchen.post(`/restaurant/orders/${a}/status`).send({ status: 'ready' });
    const early = await cashier.post(`/restaurant/orders/${a}/merge`).send({ order_id: b });
    expect(early.status).toBe(422);
    expect(early.body.error.fields.order_id).toContain('not_ready');
    await kitchen.post(`/restaurant/orders/${b}/status`).send({ status: 'ready' });
    await cashier.post('/restaurant/shifts').send({ opening_cash: '0.00' });
    await cashier
      .post(`/restaurant/orders/${b}/payments`)
      .send({ client_key: 'merge-pay-0001', method_id: methodIds.cash, amount: '10.00' });
    const paid = await cashier.post(`/restaurant/orders/${a}/merge`).send({ order_id: b });
    expect(paid.status).toBe(409);
    expect(paid.body.error.code).toBe('ORDER_HAS_PAYMENTS');
  });

  it('cancelling a merged bill puts back what both orders took from stock', async () => {
    const cashier = await api(CASHIER);
    const balance = () =>
      withTenant(prisma, CAFE, async (tx) =>
        (
          await tx.productStock.findMany({
            orderBy: [{ productId: 'asc' }, { warehouseId: 'asc' }],
          })
        ).map((r) => ({
          id: `${r.productId}|${r.warehouseId}`,
          quantity: r.quantity.toString(),
        })),
      );
    const before = await balance();
    const make = async (key: string, table: string) => {
      const r = await cashier.post('/restaurant/orders').send({
        client_key: key,
        type: 'dine_in',
        table_id: table,
        items: [{ menu_item_id: burger, size_id: sizeLarge, quantity: 1 }],
      });
      expect(r.status).toBe(201);
      return r.body.data.id as string;
    };
    const a = await make('merge-stock-01', table1);
    const b = await make('merge-stock-02', table2);
    expect((await cashier.post(`/restaurant/orders/${a}/merge`).send({ order_id: b })).status).toBe(
      200,
    );
    expect(
      (await cashier.post(`/restaurant/orders/${a}/cancel`).send({ reason: 'They left' })).status,
    ).toBe(200);
    expect(await balance()).toEqual(before);
  });
});

describe('restaurant — a bill split by its items', () => {
  it('each payment covers whole items at their share; the last one closes the bill', async () => {
    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'split-key-0001',
      type: 'dine_in',
      table_id: table1,
      items: [
        { menu_item_id: latte, quantity: 3 },
        { menu_item_id: burger, size_id: sizeLarge, quantity: 1 },
      ],
    });
    const order = created.body.data;
    const total = amount(order.totals.total as string);
    const [lattes, burgers] = order.items as { id: string }[];
    const pay = (key: string, value: string, items: unknown) =>
      cashier
        .post(`/restaurant/orders/${order.id}/payments`)
        .send({ client_key: key, method_id: methodIds.cash, amount: value, items });

    // 370 subtotal (the double burger is 175 by now); one latte is 65/370 of the 472.42 total.
    expect(total.toString()).toBe('472.42');
    const wrong = await pay('split-pay-0001', '65.00', [{ item_id: lattes?.id, quantity: 1 }]);
    expect(wrong.body.error.fields.amount).toContain('not_equal');
    const one = await pay('split-pay-0002', '82.99', [{ item_id: lattes?.id, quantity: 1 }]);
    expect(one.status).toBe(200);
    expect(one.body.data.items[0].paid_quantity).toBe(1);
    // Two are left: a third cannot be paid for again.
    const again = await pay('split-pay-0003', '248.97', [{ item_id: lattes?.id, quantity: 3 }]);
    expect(again.body.error.fields.items).toContain('too_large');
    const rest = await pay('split-pay-0004', total.subtract(amount('82.99')).toString(), [
      { item_id: lattes?.id, quantity: 2 },
      { item_id: burgers?.id, quantity: 1 },
    ]);
    expect(rest.status).toBe(200);
    expect(rest.body.data.payment).toMatchObject({ status: 'paid', due: '0.00' });
  });
});

describe('restaurant — e-receipts', () => {
  const settings = {
    enabled: true,
    environment: 'preprod',
    rin: '337690510',
    trade_name: 'Cafe',
    activity_code: '5610',
    client_id: 'client',
    client_secret: 'secret',
  };
  let orderId = '';

  it('the owner sets them up; dishes without a code need a default one', async () => {
    const owner = await api(OWNER);
    expect((await (await api(CASHIER)).get('/supermarket/e-receipts/settings')).status).toBe(403);
    expect((await (await api(OWNER_SHOP)).get('/supermarket/e-receipts/settings')).status).toBe(
      404,
    );
    const missing = await owner.patch('/supermarket/e-receipts/settings').send(settings);
    expect(missing.body.error.fields.default_item_code).toContain('required');
    const saved = await owner
      .patch('/supermarket/e-receipts/settings')
      .send({ ...settings, default_item_code: 'EG-337690510-FOOD' });
    expect(saved.status).toBe(200);
    expect(
      (
        await owner.put(`/supermarket/e-receipts/pos/${branchA}`).send({
          branch_code: '0',
          governate: 'Cairo',
          region_city: 'New Cairo',
          street: 'Axis',
          building_number: '212',
          device_serial: 'POS-A',
          pre_shared_key: 'key',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner
          .patch(`/restaurant/menu/items/${latte}`)
          .send({ eta_item_code: 'EG-337690510-LATTE' })
      ).status,
    ).toBe(200);
  });

  it('a receipt is issued when the bill is fully paid, and adds up to it', async () => {
    const cashier = await api(CASHIER);
    const created = await cashier.post('/restaurant/orders').send({
      client_key: 'eta-key-0001',
      type: 'dine_in',
      table_id: table1,
      discount: '5.00',
      discount_note: 'Slow service',
      items: [
        { menu_item_id: latte, quantity: 2 },
        { menu_item_id: burger, size_id: sizeLarge, quantity: 1 },
      ],
    });
    orderId = created.body.data.id as string;
    const total = created.body.data.totals.total as string;
    const receipts = () =>
      withTenant(prisma, CAFE, (tx) =>
        tx.etaReceipt.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } }),
      );
    const pay = (key: string, value: string) =>
      cashier
        .post(`/restaurant/orders/${orderId}/payments`)
        .send({ client_key: key, method_id: methodIds.cash, amount: value });
    await pay('eta-pay-0001', '100.00');
    expect(await receipts()).toHaveLength(0);
    const done = await pay('eta-pay-0002', amount(total).subtract(amount('100.00')).toString());
    expect(done.body.data.e_receipt).toMatchObject({ status: 'queued' });
    const [sale] = await receipts();
    expect(sale).toMatchObject({ receiptType: 's', saleId: null, status: 'queued' });
    const document = JSON.parse(sale?.document ?? '{}') as {
      totalAmount: number;
      itemData: { itemCode: string; internalCode: string }[];
    };
    expect(document.itemData.map((i) => i.itemCode)).toEqual([
      'EG-337690510-LATTE',
      'EG-337690510-FOOD',
      'EG-337690510-FOOD',
    ]);
    expect(document.itemData[2]?.internalCode).toBe('SERVICE');
    expect(Math.abs(document.totalAmount - Number(total))).toBeLessThan(0.01);
  });

  it('a partial refund issues nothing; giving everything back issues one return', async () => {
    const cashier = await api(CASHIER);
    const paid = (await cashier.get(`/restaurant/orders/${orderId}`)).body.data.payment
      .paid as string;
    const refund = (key: string, value: string) =>
      cashier.post(`/restaurant/orders/${orderId}/refunds`).send({
        client_key: key,
        method_id: methodIds.cash,
        amount: value,
        reason_id: refundReason,
      });
    const types = () =>
      withTenant(prisma, CAFE, async (tx) =>
        (await tx.etaReceipt.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })).map(
          (r) => [r.receiptType, r.receiptNumber, r.referenceUuid],
        ),
      );
    expect((await refund('eta-ref-0001', '20.00')).status).toBe(200);
    expect(await types()).toHaveLength(1);
    expect(
      (await refund('eta-ref-0002', amount(paid).subtract(amount('20.00')).toString())).status,
    ).toBe(200);
    const all = await types();
    expect(all).toHaveLength(2);
    expect(all[1]?.[0]).toBe('r');
    expect(all[1]?.[1]).toMatch(/-R$/);
    const listed = await (await api(OWNER)).get('/supermarket/e-receipts/receipts');
    expect(listed.body.data[0]).toMatchObject({ order_id: orderId, sale_id: null, type: 'r' });
  });
});
