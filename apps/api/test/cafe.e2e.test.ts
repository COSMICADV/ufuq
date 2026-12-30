import { randomUUID } from 'node:crypto';
/**
 * Business — the cafe, phases 1 and 2, end to end: the counter-first
 * setting, choice groups with rules, stations and the bar screen, payment
 * with the order (and tips), VAT inside menu prices, choices that change the
 * recipe, waste, batch prep, stock counts and the cost of each drink.
 *
 * What is proved over HTTP, with row-level security enforced (the connection
 * runs as `ufuq_app`):
 *   - the till's choices are checked against the groups' rules on the server;
 *   - an order paid at the counter is paid in the same step, in full, into
 *     the cashier's shift; a tip is kept beside it and only when allowed;
 *   - with VAT inside prices, the total is the menu price and the VAT is in it;
 *   - oat milk in place of milk takes oat milk out of stock, not milk;
 *   - the bar marks lines made; the order is ready once every line is;
 *   - waste, batches and counts move stock once, with their cost, and only
 *     the owner sees money or counts;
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
const BARISTA = { email: 'barista@cafe.test', password: 'barista-password-2026' };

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
const staff = { cashier: '', barista: '' };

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
  staff.barista = await hire('Omar', BARISTA, 'B-1');
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

// ---------------------------------------------------------------------------

let branch = '';
let store = '';
let bar = '';
let kitchen = '';
let drinks = '';
let food = '';
let latte = '';
let large = '';
let croissant = '';
let milkGroup = '';
let syrupGroup = '';
let fullFat = '';
let oat = '';
let vanilla = '';
let caramel = '';
let order = '';
let coldBrewRecipe = '';
const product = { coffee: '', milk: '', oat: '', coldbrew: '' };

async function stockOf(productId: string): Promise<string> {
  const row = await withTenant(prisma, CAFE, (tx) =>
    tx.productStock.findFirst({
      where: { productId, warehouseId: store },
      select: { quantity: true },
    }),
  );
  return row ? row.quantity.toString() : '0';
}

const key = (): string => randomUUID();

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO }).format(new Date());
}

describe('cafe — setting up', () => {
  it('the owner turns the cafe on, adds stations, and sends categories to them', async () => {
    const owner = await api(OWNER);
    const b = await owner.post('/restaurant/branches').send({ name: 'Zamalek', tax_rate: '14.00' });
    expect(b.status).toBe(201);
    branch = (b.body.data as { id: string }[])[0]?.id ?? '';
    const w = await owner
      .post('/warehouses')
      .send({ name_ar: 'مخزن البار', name_en: 'Bar store', type: 'branch' });
    store = w.body.data.id as string;
    for (const [key, unit, cost, qty] of [
      ['coffee', 'kg', '900.00', '10'],
      ['milk', 'litre', '42.50', '20'],
      ['oat', 'litre', '120.00', '5'],
      ['coldbrew', 'litre', '0.00', '0'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: key,
        name_en: key,
        sku: `CAFE-${key}`,
        unit,
        cost_price: cost,
        ...(qty === '0'
          ? {}
          : { initial_stock: { warehouse_id: store, quantity: qty, unit_cost: cost } }),
      });
      expect(r.status).toBe(201);
      product[key] = r.body.data.id as string;
    }
    expect(
      (await owner.patch(`/restaurant/branches/${branch}`).send({ warehouse_id: store })).status,
    ).toBe(200);

    const settings = await owner
      .put('/restaurant/cafe/settings')
      .send({ counter_first: true, prices_include_tax: true, tips: true });
    expect(settings.status).toBe(200);
    expect(settings.body.data).toEqual({
      counter_first: true,
      prices_include_tax: true,
      tips: true,
      discount_limit: null,
    });

    const s1 = await owner.post('/restaurant/stations').send({ name: 'Bar', sort_order: 1 });
    expect(s1.status).toBe(201);
    const s2 = await owner.post('/restaurant/stations').send({ name: 'Kitchen', sort_order: 2 });
    const stations = s2.body.data as { id: string; name: string }[];
    bar = stations.find((s) => s.name === 'Bar')?.id ?? '';
    kitchen = stations.find((s) => s.name === 'Kitchen')?.id ?? '';
    expect(
      (await owner.post('/restaurant/stations').send({ name: 'bar' })).body.error.fields.name,
    ).toContain('already_taken');

    const c1 = await owner
      .post('/restaurant/menu/categories')
      .send({ name: 'Drinks', station_id: bar });
    expect(c1.status).toBe(201);
    const c2 = await owner
      .post('/restaurant/menu/categories')
      .send({ name: 'Food', station_id: kitchen });
    const cats = c2.body.data.categories as {
      id: string;
      name: string;
      station_id: string | null;
    }[];
    drinks = cats.find((c) => c.name === 'Drinks')?.id ?? '';
    food = cats.find((c) => c.name === 'Food')?.id ?? '';
    expect(cats.find((c) => c.id === drinks)?.station_id).toBe(bar);
    expect(
      (
        await owner
          .post('/restaurant/menu/categories')
          .send({ name: 'X', station_id: generateId() })
      ).body.error.fields.station_id,
    ).toContain('not_found');

    const l = await owner.post('/restaurant/menu/items').send({
      category_id: drinks,
      name: 'Latte',
      price: '0.00',
      sizes: [
        { name: 'Small', price: '60.00' },
        { name: 'Large', price: '75.00' },
      ],
    });
    latte = l.body.data.id as string;
    large =
      (l.body.data.sizes as { id: string; name: string }[]).find((s) => s.name === 'Large')?.id ??
      '';
    const c = await owner
      .post('/restaurant/menu/items')
      .send({ category_id: food, name: 'Croissant', price: '45.00' });
    croissant = c.body.data.id as string;
    expect(
      (
        await owner.put(`/restaurant/menu/items/${latte}/recipe`).send({
          lines: [
            { product_id: product.coffee, quantity: '0.018' },
            { product_id: product.milk, quantity: '0.200' },
          ],
        })
      ).status,
    ).toBe(200);
  });

  it('the owner makes choice groups with rules and gives them to an item', async () => {
    const owner = await api(OWNER);
    const bad = await owner.post('/restaurant/menu/groups').send({
      name: 'Bad',
      min_choices: 2,
      max_choices: 1,
      choices: [{ name: 'A', price: '0' }],
    });
    expect(bad.status).toBe(422);
    const milk = await owner.post('/restaurant/menu/groups').send({
      name: 'Milk',
      min_choices: 1,
      max_choices: 1,
      choices: [
        { name: 'Full fat', price: '0.00' },
        { name: 'Oat', price: '15.00' },
      ],
    });
    expect(milk.status).toBe(201);
    milkGroup = milk.body.data.id as string;
    fullFat = milk.body.data.choices[0].id as string;
    oat = milk.body.data.choices[1].id as string;
    const syrup = await owner.post('/restaurant/menu/groups').send({
      name: 'Syrup',
      min_choices: 0,
      max_choices: 2,
      choices: [
        { name: 'Vanilla', price: '10.00' },
        { name: 'Caramel', price: '10.00' },
        { name: 'Hazelnut', price: '10.00' },
      ],
    });
    syrupGroup = syrup.body.data.id as string;
    vanilla = syrup.body.data.choices[0].id as string;
    caramel = syrup.body.data.choices[1].id as string;

    // Editing keeps the ids of choices that stay; a removed choice is archived.
    const edited = await owner.put(`/restaurant/menu/groups/${syrupGroup}`).send({
      name: 'Syrup',
      min_choices: 0,
      max_choices: 2,
      choices: [
        { id: vanilla, name: 'Vanilla', price: '10.00' },
        { id: caramel, name: 'Caramel', price: '12.00' },
      ],
    });
    expect(edited.status).toBe(200);
    expect(
      (edited.body.data.choices as { id: string; price: string }[]).map((c) => [c.id, c.price]),
    ).toEqual([
      [vanilla, '10.00'],
      [caramel, '12.00'],
    ]);

    const set = await owner
      .put(`/restaurant/menu/items/${latte}/groups`)
      .send({ group_ids: [milkGroup, syrupGroup] });
    expect(set.status).toBe(200);
    // Oat milk goes in place of milk.
    const recipe = await owner.put(`/restaurant/menu/choices/${oat}/recipe`).send({
      lines: [{ product_id: product.oat, quantity: '0.200', replaces_product_id: product.milk }],
    });
    expect(recipe.status).toBe(200);
    expect(recipe.body.data.lines[0]).toMatchObject({ quantity: '0.200', cost: '24.00' });
    expect(
      (
        await owner.put(`/restaurant/menu/choices/${oat}/recipe`).send({
          lines: [{ product_id: product.oat, quantity: '1', replaces_product_id: product.oat }],
        })
      ).body.error.fields['lines.0.replaces_product_id'],
    ).toContain('same_product');

    // The team: a cashier, and a barista tied to the bar.
    const put = (id: string, role: string, station?: string) =>
      owner.put(`/restaurant/staff/${id}`).send({
        branch_id: branch,
        role,
        working_days: [6, 7, 1, 2, 3],
        ...(station ? { station_id: station } : {}),
      });
    expect((await put(staff.cashier, 'cashier')).status).toBe(200);
    expect((await put(staff.barista, 'barista', bar)).status).toBe(200);

    const menu = await (await api(CASHIER)).get('/restaurant/menu');
    const item = (
      menu.body.data.items as { id: string; groups: { name: string; choices: unknown[] }[] }[]
    ).find((i) => i.id === latte);
    expect(item?.groups.map((g) => [g.name, g.choices.length])).toEqual([
      ['Milk', 2],
      ['Syrup', 2],
    ]);
    const me = await (await api(BARISTA)).get('/restaurant/me');
    expect(me.body.data.role).toBe('barista');
    expect(me.body.data.station).toEqual({ id: bar, name: 'Bar' });
    expect(me.body.data.cafe.counter_first).toBe(true);
    expect(me.body.data.actions).toEqual([
      'kitchen.view',
      'kitchen.update',
      'stock.waste',
      'stock.batch',
    ]);
  });
});

describe('cafe — the counter and the bar', () => {
  it('checks choices against the group rules', async () => {
    const cashier = await api(CASHIER);
    const send = (choiceIds: string[]) =>
      cashier.post('/restaurant/orders').send({
        client_key: `rules-${String(Math.random()).slice(2, 12)}`,
        type: 'takeaway',
        items: [{ menu_item_id: latte, size_id: large, quantity: 1, choice_ids: choiceIds }],
      });
    expect((await send([])).body.error.fields[`items.0.groups.${milkGroup}`]).toContain('too_few');
    expect((await send([fullFat, oat])).body.error.fields[`items.0.groups.${milkGroup}`]).toContain(
      'too_many',
    );
    expect((await send([fullFat, generateId()])).body.error.fields['items.0.choice_ids']).toContain(
      'invalid',
    );
  });

  it('takes the order and its payment in one step, VAT inside, with a tip', async () => {
    const cashier = await api(CASHIER);
    const base = {
      type: 'takeaway',
      customer_name: 'Mona',
      items: [
        { menu_item_id: latte, size_id: large, quantity: 1, choice_ids: [oat, vanilla] },
        { menu_item_id: croissant, quantity: 1 },
      ],
    };
    // No shift: no money.
    const methods = await cashier.get('/restaurant/payment-methods');
    const cash =
      (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'cash')?.id ??
      '';
    const noShift = await cashier.post('/restaurant/orders').send({
      ...base,
      client_key: 'counter-0001',
      payments: [{ method_id: cash, amount: '145.00' }],
    });
    expect(noShift.status).toBe(409);
    expect((await cashier.post('/restaurant/shifts').send({ opening_cash: '500.00' })).status).toBe(
      201,
    );
    // The payments must make the total.
    const short = await cashier.post('/restaurant/orders').send({
      ...base,
      client_key: 'counter-0002',
      payments: [{ method_id: cash, amount: '100.00' }],
    });
    expect(short.body.error.fields.payments).toContain('not_equal');

    const created = await cashier.post('/restaurant/orders').send({
      ...base,
      client_key: 'counter-0003',
      payments: [{ method_id: cash, amount: '145.00', tip: '5.00' }],
    });
    expect(created.status).toBe(201);
    order = created.body.data.id as string;
    // 75 + 15 + 10 + 45, VAT inside: 145 × 14 ÷ 114.
    expect(created.body.data.totals).toMatchObject({
      subtotal: '145.00',
      tax: '17.81',
      total: '145.00',
    });
    expect(created.body.data.payment).toMatchObject({ status: 'paid', due: '0.00' });
    expect(created.body.data.payment.lines[0]).toMatchObject({ amount: '145.00', tip: '5.00' });
    const line = created.body.data.items[0];
    expect(line.station).toEqual({ id: bar, name: 'Bar' });
    expect(line.options).toEqual([
      { kind: 'choice', group: 'Milk', name: 'Oat', price: '15.00' },
      { kind: 'choice', group: 'Syrup', name: 'Vanilla', price: '10.00' },
    ]);
    // Oat milk in place of milk.
    expect(await stockOf(product.coffee)).toBe('9.982');
    expect(await stockOf(product.milk)).toBe('20');
    expect(await stockOf(product.oat)).toBe('4.8');
    // 0.018 × 900 + 0.2 × 120
    expect(
      (await (await api(OWNER)).get(`/restaurant/orders/${order}`)).body.data.totals.cost,
    ).toBe('40.20');

    const shift = await cashier.get('/restaurant/shifts/current');
    expect(shift.body.data.totals).toMatchObject({ tips: '5.00', cash_tips: '5.00' });
    expect(shift.body.data.expected_cash).toBe('650.00');
  });

  it('the bar sees its lines without prices and marks them made; the order follows', async () => {
    const barista = await api(BARISTA);
    const listed = await barista.get(`/restaurant/orders?view=kitchen&station_id=${bar}`);
    expect(listed.status).toBe(200);
    const mine = (
      listed.body.data as {
        id: string;
        totals?: unknown;
        items: { id: string; station: { id: string } | null }[];
      }[]
    ).find((o) => o.id === order);
    expect(mine).toBeDefined();
    expect(mine?.totals).toBeUndefined();
    const [drinkLine, foodLine] = mine?.items ?? [];
    const made = await barista
      .post(`/restaurant/orders/${order}/items/${drinkLine?.id ?? ''}/made`)
      .send({ made: true });
    expect(made.status).toBe(200);
    expect(made.body.data.status).toBe('preparing');
    expect(made.body.data.items[0].made_at).not.toBeNull();
    const done = await barista
      .post(`/restaurant/orders/${order}/items/${foodLine?.id ?? ''}/made`)
      .send({ made: true });
    expect(done.body.data.status).toBe('ready');
    const undo = await barista
      .post(`/restaurant/orders/${order}/items/${foodLine?.id ?? ''}/made`)
      .send({ made: false });
    expect(undo.body.data.status).toBe('preparing');
    const again = await barista
      .post(`/restaurant/orders/${order}/items/${foodLine?.id ?? ''}/made`)
      .send({ made: true });
    expect(again.body.data.status).toBe('ready');
    // The cashier hands it over.
    expect(
      (
        await (await api(CASHIER))
          .post(`/restaurant/orders/${order}/status`)
          .send({ status: 'picked_up' })
      ).status,
    ).toBe(200);
    // The cashier does not make drinks.
    expect(
      (
        await (await api(CASHIER))
          .post(`/restaurant/orders/${order}/items/${foodLine?.id ?? ''}/made`)
          .send({ made: false })
      ).status,
    ).toBe(403);
  });

  it('a tip is refused when the cafe does not take tips', async () => {
    const owner = await api(OWNER);
    await owner.put('/restaurant/cafe/settings').send({ tips: false });
    const cashier = await api(CASHIER);
    const methods = await cashier.get('/restaurant/payment-methods');
    const cash =
      (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'cash')?.id ??
      '';
    const r = await cashier.post('/restaurant/orders').send({
      client_key: 'counter-0004',
      type: 'takeaway',
      items: [{ menu_item_id: croissant, quantity: 1 }],
      payments: [{ method_id: cash, amount: '45.00', tip: '2.00' }],
    });
    expect(r.body.error.fields['payments.0.tip']).toContain('not_allowed');
    await owner.put('/restaurant/cafe/settings').send({ tips: true });
  });
});

describe('cafe — stock behind the bar', () => {
  it('the barista logs waste once; only the owner sees its cost', async () => {
    const barista = await api(BARISTA);
    const body = {
      client_key: 'waste-0001',
      product_id: product.milk,
      quantity: '0.5',
      reason: 'spilled',
    };
    const w = await barista.post('/restaurant/stock/waste').send(body);
    expect(w.status).toBe(201);
    expect(w.body.data.cost).toBeUndefined();
    const again = await barista.post('/restaurant/stock/waste').send(body);
    expect(again.body.data.id).toBe(w.body.data.id);
    expect(await stockOf(product.milk)).toBe('19.5');
    const owner = await (await api(OWNER)).get(`/restaurant/stock/waste?branch_id=${branch}`);
    expect(owner.body.data[0]).toMatchObject({
      reason: 'spilled',
      quantity: '0.500',
      cost: '21.25',
    });
    expect(
      (
        await barista
          .post('/restaurant/stock/waste')
          .send({ ...body, client_key: 'waste-0002', reason: 'stolen' })
      ).status,
    ).toBe(422);
  });

  it('a batch of cold brew uses coffee and makes cold brew at its cost', async () => {
    const owner = await api(OWNER);
    const saved = await owner.post('/restaurant/prep-recipes').send({
      product_id: product.coldbrew,
      yield: '1',
      lines: [{ product_id: product.coffee, quantity: '0.100' }],
    });
    expect(saved.status).toBe(201);
    coldBrewRecipe = saved.body.data[0].id as string;
    expect(saved.body.data[0].batch_cost).toBe('90.00');
    const batch = await (await api(BARISTA)).post('/restaurant/stock/batches').send({
      client_key: 'batch-0001',
      recipe_id: coldBrewRecipe,
      batches: '2',
    });
    expect(batch.status).toBe(201);
    expect(batch.body.data).toMatchObject({ batches: '2.000', made: '2.000' });
    expect(await stockOf(product.coffee)).toBe('9.782');
    expect(await stockOf(product.coldbrew)).toBe('2');
    const avg = await withTenant(prisma, CAFE, (tx) =>
      tx.productStock.findFirst({ where: { productId: product.coldbrew, warehouseId: store } }),
    );
    expect(avg?.averageCost.toString()).toBe('90');
  });

  it('the owner counts: the books follow, and the gap is kept with its value', async () => {
    const owner = await api(OWNER);
    expect(
      (
        await (await api(BARISTA))
          .post('/restaurant/stock/counts')
          .send({ client_key: 'count-0000', lines: [{ product_id: product.milk, counted: '1' }] })
      ).status,
    ).toBe(403);
    const counted = await owner.post('/restaurant/stock/counts').send({
      client_key: 'count-0001',
      branch_id: branch,
      lines: [
        { product_id: product.milk, counted: '19' },
        { product_id: product.coffee, counted: '9.782' },
      ],
    });
    expect(counted.status).toBe(201);
    expect(counted.body.data.gap_value).toBe('-21.25');
    expect(await stockOf(product.milk)).toBe('19');
    expect(await stockOf(product.coffee)).toBe('9.782');
  });

  it('the cost report shows each drink’s cost and margin before VAT', async () => {
    const report = await (
      await api(OWNER)
    ).get(`/restaurant/cafe/costs?from=${today()}&to=${today()}`);
    expect(report.status).toBe(200);
    const items = report.body.data.items as {
      name: string;
      size_name: string | null;
      sales: string;
      cost: string;
      margin_percent: string | null;
      unknown_units: number;
    }[];
    // 100.00 with VAT inside → 87.72 before VAT; cost 40.20.
    expect(items.find((i) => i.name === 'Latte')).toMatchObject({
      size_name: 'Large',
      sales: '87.72',
      cost: '40.20',
      margin_percent: '54.2',
    });
    expect(items.find((i) => i.name === 'Croissant')).toMatchObject({
      sales: '39.47',
      unknown_units: 1,
      margin_percent: null,
    });
    expect(report.body.data.totals).toMatchObject({ waste: '21.25', count_gap: '-21.25' });
    expect(
      (await (await api(CASHIER)).get(`/restaurant/cafe/costs?from=${today()}&to=${today()}`))
        .status,
    ).toBe(403);
  });

  it('the sales report: net of VAT, by hour, product, category and method; owner only', async () => {
    const owner = await api(OWNER);
    const r = await owner.get(`/restaurant/sales?from=${today()}&to=${today()}`);
    expect(r.status).toBe(200);
    const data = r.body.data;
    // 145.00 with VAT inside: 127.19 before VAT, shared 87.72 + 39.47 over the lines.
    expect(data.totals).toMatchObject({
      orders: 1,
      net_sales: '127.19',
      tax: '17.81',
      total: '145.00',
      average_order: '127.19',
      cost: null,
      cancelled_orders: 0,
    });
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: CAIRO,
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(new Date()),
    );
    // A test that crosses the hour may see the next one; the order is in one of them.
    const busy = (data.by_hour as { key: string; orders: number }[]).filter((h) => h.orders > 0);
    expect(busy).toHaveLength(1);
    expect([hour, (hour + 23) % 24]).toContain(Number(busy[0]!.key));
    expect(data.by_type.find((t: { key: string }) => t.key === 'takeaway')).toMatchObject({
      orders: 1,
      net_sales: '127.19',
    });
    const products = data.products as { name: string; net_sales: string; units: number }[];
    expect(products.map((p) => [p.name, p.net_sales, p.units])).toEqual([
      ['Latte', '87.72', 1],
      ['Croissant', '39.47', 1],
    ]);
    expect(data.categories).toHaveLength(2);
    const names = new Map(
      (data.names.categories as { id: string; name: string }[]).map((c) => [c.id, c.name]),
    );
    expect(names.size).toBeGreaterThan(0);
    expect(data.methods[0]).toMatchObject({
      kind: 'cash',
      payments: '145.00',
      refunds: '0.00',
      net: '145.00',
      tips: '5.00',
      count: 1,
    });
    expect(data.previous).toMatchObject({ orders: 0, net_sales: '0.00' });
    expect(data.change).toEqual({ orders: null, net_sales: null });
    // Today when no day is named; a range the wrong way round, or too long, is refused.
    expect((await owner.get('/restaurant/sales')).body.data.totals.orders).toBe(1);
    expect(
      (await owner.get(`/restaurant/sales?from=2026-12-10&to=2026-12-01`)).body.error.fields.to,
    ).toEqual(['invalid']);
    expect(
      (await owner.get(`/restaurant/sales?from=2024-01-01&to=2026-01-01`)).body.error.fields.to,
    ).toEqual(['too_long']);
    expect((await (await api(CASHIER)).get('/restaurant/sales')).status).toBe(403);
    // Another company sees nothing of this cafe's sales; a shop has no such report.
    expect((await (await api(OWNER_OTHER)).get('/restaurant/sales')).body.data.totals.orders).toBe(
      0,
    );
    expect((await (await api(OWNER_SHOP)).get('/restaurant/sales')).status).toBe(404);
  });

  it('the owner buys from a supplier: order, receive into the branch, bill and pay', async () => {
    const owner = await api(OWNER);
    const options = (await owner.get('/supermarket/purchasing/options')).body.data;
    expect(options).toMatchObject({ can_create: true, can_receive: true, can_approve: true });
    expect(options).toMatchObject({ can_add_supplier: true, direct_orders: false });
    expect(options.warehouses.map((w: { id: string }) => w.id)).toContain(store);
    const supplier = (
      await owner.post('/suppliers').send({ name: 'Nile Dairy', phone: '+20 100 222 3333' })
    ).body.data.id as string;
    const before = Number(await stockOf(product.milk));
    const order = await owner.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: store,
      lines: [{ product_id: product.milk, quantity: '12', unit_cost: '30.00' }],
      submit: true,
    });
    expect(order.status).toBe(201);
    expect(order.body.data).toMatchObject({ status: 'approved' });
    const id = order.body.data.id as string;
    const line = order.body.data.lines[0].id as string;
    const received = await owner
      .post(`/supermarket/purchasing/orders/${id}/receipts`)
      .send({ client_key: key(), lines: [{ line_id: line, quantity: '12' }] });
    expect(received.body.data.status).toBe('received');
    expect(Number(await stockOf(product.milk))).toBe(before + 12);
    const unit = order.body.data.lines[0].unit_cost as string;
    const bill = await owner.post(`/supermarket/purchasing/orders/${id}/bills`).send({
      reference: 'ND-77',
      bill_date: today(),
      lines: [{ line_id: line, quantity: '12', unit_price: unit }],
    });
    expect(bill.body.data.status).toBe('matched');
    const paid = await owner
      .post(`/supermarket/purchasing/bills/${bill.body.data.id as string}/pay`)
      .send({ method: 'Cash' });
    expect(paid.body.data.status).toBe('paid');
    // The cafe's team has no part in buying; a company with no till has none at all.
    expect((await (await api(CASHIER)).get('/supermarket/purchasing/options')).status).toBe(403);
    expect((await (await api(CASHIER)).get(`/supermarket/purchasing/orders/${id}`)).status).toBe(
      403,
    );
  });

  it('stock on a past day, from the ledger; never a day still to come', async () => {
    const owner = await api(OWNER);
    const now = (await owner.get('/restaurant/stock/on-day')).body.data;
    expect(now.date).toBe(today());
    const milk = (
      now.items as { product: { id: string }; quantity: string; quantity_now: string }[]
    ).find((i) => i.product.id === product.milk)!;
    expect(milk.quantity).toBe(milk.quantity_now);
    expect(Number(milk.quantity)).toBe(Number(await stockOf(product.milk)));
    // Everything here moved today: yesterday the bar held none of it.
    const [y, m, d] = today().split('-').map(Number) as [number, number, number];
    const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    const before = (await owner.get(`/restaurant/stock/on-day?date=${yesterday}`)).body.data;
    const milkThen = (before.items as { product: { id: string }; quantity: string }[]).find(
      (i) => i.product.id === product.milk,
    )!;
    expect(Number(milkThen.quantity)).toBe(0);
    const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    expect(
      (await owner.get(`/restaurant/stock/on-day?date=${tomorrow}`)).body.error.fields.date,
    ).toEqual(['future']);
    expect((await (await api(CASHIER)).get('/restaurant/stock/on-day')).status).toBe(403);
  });

  it('the owner changes a cost with a reason: held stock’s average, else the product’s own', async () => {
    const owner = await api(OWNER);
    const held = await owner.post('/restaurant/stock/cost-changes').send({
      product_id: product.milk,
      new_cost: '33.50',
      reason: 'Supplier raised the price',
    });
    expect(held.status).toBe(201);
    expect(held.body.data).toMatchObject({
      scope: 'stock',
      new_cost: '33.50',
      reason: 'Supplier raised the price',
    });
    const products = (await owner.get('/restaurant/stock/products')).body.data as {
      id: string;
      unit_cost: string;
    }[];
    expect(products.find((p) => p.id === product.milk)!.unit_cost).toBe('33.50');
    expect(
      (
        await owner
          .post('/restaurant/stock/cost-changes')
          .send({ product_id: product.milk, new_cost: '33.5', reason: 'again' })
      ).body.error.fields.new_cost,
    ).toEqual(['unchanged']);
    expect(
      (
        await owner
          .post('/restaurant/stock/cost-changes')
          .send({ product_id: product.milk, new_cost: '34.00', reason: '   ' })
      ).body.error.fields.reason,
    ).toEqual(['required']);
    // An item the bar holds none of: its own cost price moves.
    const none = (
      await owner.post('/products').send({
        name_ar: 'هيل',
        name_en: 'Cardamom',
        sku: 'CAFE-cardamom',
        unit: 'kg',
        cost_price: '400.00',
      })
    ).body.data as { id: string };
    const own = await owner
      .post('/restaurant/stock/cost-changes')
      .send({ product_id: none.id, new_cost: '420.00', reason: 'New price list' });
    expect(own.body.data).toMatchObject({
      scope: 'product',
      old_cost: '400.00',
      new_cost: '420.00',
      quantity: '0.000',
    });
    const list = (await owner.get('/restaurant/stock/cost-changes')).body.data as {
      product: { id: string };
    }[];
    expect(list.map((c) => c.product.id).slice(0, 2)).toEqual([none.id, product.milk]);
    expect(
      (
        await (await api(CASHIER))
          .post('/restaurant/stock/cost-changes')
          .send({ product_id: product.milk, new_cost: '1.00', reason: 'x' })
      ).status,
    ).toBe(403);
    const audit = await withTenant(prisma, CAFE, (tx) =>
      tx.auditLog.count({ where: { action: 'STOCK_COST_CHANGED' } }),
    );
    expect(audit).toBe(2);
  });

  it('another company sees none of it', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get('/restaurant/stations')).body.data).toEqual([]);
    expect((await other.get('/restaurant/menu/groups')).body.data).toEqual([]);
    expect(
      (await other.put(`/restaurant/menu/choices/${oat}/recipe`).send({ lines: [] })).status,
    ).toBe(404);
    expect((await other.get('/restaurant/cafe/settings')).body.data.counter_first).toBe(false);
  });
});

describe('cafe — regulars (phase 3)', () => {
  let mona = '';
  let cash = '';
  const latteLine = (quantity = 1) => ({
    menu_item_id: latte,
    size_id: large,
    quantity,
    choice_ids: [fullFat],
  });
  const card = async () =>
    (await (await api(CASHIER)).get(`/restaurant/loyalty/cards/${mona}`)).body.data as {
      stamps: number;
      needed: number | null;
      full: boolean;
      entries: { kind: string; stamps: number }[];
    };

  it('one customer list: the cafe finds and adds customers by phone, without credit', async () => {
    const cashier = await api(CASHIER);
    const made = await cashier.post('/customers').send({ phone: '01001234567', name: 'Mona' });
    expect(made.status).toBe(201);
    mona = made.body.data.id as string;
    const found = await cashier.get('/customers/lookup').query({ phone: '0100 123 4567' });
    expect(found.body.data).toMatchObject({ id: mona, name: 'Mona' });
    // Accounts on credit are the store's.
    const owner = await api(OWNER);
    const credit = await owner.patch(`/customers/${mona}`).send({ credit_limit: '500.00' });
    expect(credit.body.error.fields.credit_limit).toContain('not_allowed');
    expect(
      (await owner.get(`/customers/${mona}/statement`).query({ month: '2026-12' })).status,
    ).toBe(404);
    // The barista makes drinks; customers are for the till.
    expect((await (await api(BARISTA)).get('/customers')).status).toBe(403);
    const methods = await cashier.get('/restaurant/payment-methods');
    cash = (methods.body.data as { id: string; kind: string }[]).find((m) => m.kind === 'cash')!.id;
  });

  it('the owner sets up the stamp card; the till reads it', async () => {
    const owner = await api(OWNER);
    const empty = await owner
      .put('/restaurant/loyalty')
      .send({ name: 'Coffee card', stamps_needed: 3, active: true, item_ids: [] });
    expect(empty.body.error.fields.item_ids).toContain('required');
    const saved = await owner
      .put('/restaurant/loyalty')
      .send({ name: 'Coffee card', stamps_needed: 3, active: true, item_ids: [latte] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.program).toMatchObject({ stamps_needed: 3, item_ids: [latte] });
    const cashier = await api(CASHIER);
    expect((await cashier.get('/restaurant/loyalty')).body.data.program.name).toBe('Coffee card');
    expect(
      (
        await cashier
          .put('/restaurant/loyalty')
          .send({ name: 'Mine', stamps_needed: 2, active: true, item_ids: [latte] })
      ).status,
    ).toBe(403);
    expect(await card()).toMatchObject({ stamps: 0, needed: 3, full: false });
  });

  it('a paid order with a customer earns a stamp per drink; a full card gives one free', async () => {
    const cashier = await api(CASHIER);
    const two = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0001',
      type: 'takeaway',
      customer_id: mona,
      items: [latteLine(2), { menu_item_id: croissant, quantity: 1 }],
      payments: [{ method_id: cash, amount: '195.00' }],
    });
    expect(two.status).toBe(201);
    // The customer's name is called when none is typed.
    expect(two.body.data).toMatchObject({
      customer_name: 'Mona',
      customer: { id: mona, name: 'Mona' },
    });
    expect((await card()).stamps).toBe(2);
    await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0002',
      type: 'takeaway',
      customer_id: mona,
      items: [latteLine()],
      payments: [{ method_id: cash, amount: '75.00' }],
    });
    expect(await card()).toMatchObject({ stamps: 3, full: true });

    // Only a qualifying line is free, only with a customer.
    const croissantFree = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0003',
      type: 'takeaway',
      customer_id: mona,
      redeem_line: 1,
      items: [latteLine(), { menu_item_id: croissant, quantity: 1 }],
    });
    expect(croissantFree.body.error.fields.redeem_line).toContain('not_allowed');
    const nobody = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0004',
      type: 'takeaway',
      redeem_line: 0,
      items: [latteLine()],
    });
    expect(nobody.body.error.fields.customer_id).toContain('required');

    const free = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0005',
      type: 'takeaway',
      customer_id: mona,
      redeem_line: 0,
      items: [latteLine(), { menu_item_id: croissant, quantity: 1 }],
      payments: [{ method_id: cash, amount: '45.00' }],
    });
    expect(free.status).toBe(201);
    expect(free.body.data.totals).toMatchObject({
      subtotal: '120.00',
      discount: '75.00',
      reward: '75.00',
      total: '45.00',
    });
    // Three stamps used; the free latte earns none.
    expect(await card()).toMatchObject({ stamps: 0, full: false });
    const again = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0006',
      type: 'takeaway',
      customer_id: mona,
      redeem_line: 0,
      items: [latteLine()],
    });
    expect(again.body.error.fields.redeem_line).toContain('too_few');
    const detail = await cashier.get(`/customers/${mona}`);
    expect(detail.body.data.orders).toHaveLength(3);
  });

  it('a table order earns when paid; a cancelled order gives its stamps back', async () => {
    const cashier = await api(CASHIER);
    const later = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0007',
      type: 'takeaway',
      customer_id: mona,
      items: [latteLine()],
    });
    expect((await card()).stamps).toBe(0);
    const paid = await cashier
      .post(`/restaurant/orders/${later.body.data.id as string}/payments`)
      .send({ client_key: 'regular-pay-0007', method_id: cash, amount: '75.00' });
    expect(paid.status).toBe(200);
    expect((await card()).stamps).toBe(1);

    // The owner corrects a card with a note; never below zero.
    const owner = await api(OWNER);
    const added = await owner
      .post(`/restaurant/loyalty/cards/${mona}/adjust`)
      .send({ stamps: 2, note: 'Paper card brought in' });
    expect(added.status).toBe(200);
    expect(added.body.data).toMatchObject({ stamps: 3, full: true });
    expect(
      (
        await owner
          .post(`/restaurant/loyalty/cards/${mona}/adjust`)
          .send({ stamps: -5, note: 'Too many' })
      ).status,
    ).toBe(422);
    expect(
      (
        await cashier
          .post(`/restaurant/loyalty/cards/${mona}/adjust`)
          .send({ stamps: 1, note: 'Me' })
      ).status,
    ).toBe(403);

    // An unpaid order uses the card, then is cancelled: the stamps come back.
    const used = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0008',
      type: 'takeaway',
      customer_id: mona,
      redeem_line: 0,
      items: [latteLine()],
    });
    expect(used.status).toBe(201);
    expect((await card()).stamps).toBe(0);
    const cancelled = await owner
      .post(`/restaurant/orders/${used.body.data.id as string}/cancel`)
      .send({ reason: 'Customer left' });
    expect(cancelled.status).toBe(200);
    const after = await card();
    expect(after.stamps).toBe(3);
    expect(after.entries[0]).toMatchObject({ kind: 'cancel', stamps: 3 });

    // A free item alone has nothing to pay: it is paid as it is taken.
    const alone = await cashier.post('/restaurant/orders').send({
      client_key: 'regular-0009',
      type: 'takeaway',
      customer_id: mona,
      redeem_line: 0,
      items: [latteLine()],
    });
    expect(alone.body.data.totals.total).toBe('0.00');
    expect(alone.body.data.payment.status).toBe('paid');
    expect((await card()).stamps).toBe(0);
  });

  it('another company sees none of the customers or cards', async () => {
    const other = await api(OWNER_OTHER);
    expect((await other.get('/customers')).body.data).toEqual([]);
    expect((await other.get(`/restaurant/loyalty/cards/${mona}`)).status).toBe(404);
    expect((await other.get('/restaurant/loyalty')).body.data.program).toBeNull();
  });
});
