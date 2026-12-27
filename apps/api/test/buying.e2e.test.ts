/**
 * Business — Supermarket, phase 2a end-to-end: buying.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - a cashier has no part in buying; a supervisor sees only their branch;
 *   - a branch manager's order of direct-order goods for their own branch is
 *     approved at once; anything else waits for the owner or a buyer;
 *   - a branch manager cannot order for another branch;
 *   - reorder suggestions count stock on hand and on order;
 *   - receiving puts stock into the warehouse through the ledger at the
 *     ordered cost, refuses damaged goods, never takes more than is
 *     outstanding, and a repeated delivery is received once;
 *   - a bill is matched against the order and what arrived; one that does
 *     not match must be approved with a note before it can be paid;
 *   - cancelling needs nothing to have arrived; closing stops the rest;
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
const MANAGER = { email: 'manager@market.test', password: 'manager-password-2026' };
const BUYER = { email: 'buyer@market.test', password: 'buyer-password-2026' };
const SUPERVISOR_B = { email: 'supervisor-b@market.test', password: 'supervisor-b-password-2026' };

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
const staff = { cashier: '', manager: '', buyer: '', supervisorB: '' };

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
  staff.manager = await hire('Mona', MANAGER, 'M-1');
  staff.buyer = await hire('Bassem', BUYER, 'B-1');
  staff.supervisorB = await hire('Nour', SUPERVISOR_B, 'S-2');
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
let supplier = '';
const product = { milk: '', rice: '' };
let milkOrder = '';
let riceOrder = '';
let riceLine = '';
let matchedBill = '';
let reviewBill = '';

const key = (): string => generateId().replace(/-/g, '');

async function stockOf(productId: string, warehouseId: string): Promise<string> {
  return withTenant(prisma, MARKET, async (tx) => {
    const row = await tx.productStock.findFirst({ where: { productId, warehouseId } });
    return row ? row.quantity.toString() : '0';
  });
}

describe('buying — setup and who may do what', () => {
  it('sets up two branches with their warehouses, a supplier, products and the team', async () => {
    const owner = await api(OWNER);
    for (const [name, wname] of [
      ['Nasr City', 'Nasr City store'],
      ['Maadi', 'Maadi store'],
    ] as const) {
      const w = await owner
        .post('/warehouses')
        .send({ name_ar: wname, name_en: wname, type: 'branch' });
      expect(w.status).toBe(201);
      const b = await owner.post('/restaurant/branches').send({ name });
      const id = (b.body.data as { id: string; name: string }[]).find((x) => x.name === name)!.id;
      await owner.patch(`/restaurant/branches/${id}`).send({ warehouse_id: w.body.data.id });
      if (name === 'Nasr City') {
        branchA = id;
        storeA = w.body.data.id as string;
      } else {
        branchB = id;
        storeB = w.body.data.id as string;
      }
    }
    const s = await owner
      .post('/suppliers')
      .send({ name: 'Delta Foods', phone: '+20 100 000 0000' });
    expect(s.status).toBe(201);
    supplier = s.body.data.id as string;
    for (const [k, sku, cost, min, stock] of [
      ['milk', 'MILK-1', '30.00', '10', '4'],
      ['rice', 'RICE-1', '30.00', '50', '5'],
    ] as const) {
      const r = await owner.post('/products').send({
        name_ar: k,
        name_en: k,
        sku,
        unit: 'piece',
        cost_price: cost,
        selling_price: '45.00',
        min_stock: min,
        supplier_id: supplier,
        initial_stock: { warehouse_id: storeA, quantity: stock, unit_cost: cost },
      });
      expect(r.status).toBe(201);
      product[k] = r.body.data.id as string;
    }
    expect(
      (await owner.patch(`/supermarket/products/${product.milk}`).send({ order_direct: true })).body
        .data.order_direct,
    ).toBe(true);
    const team = (role: string, branch: string) => ({
      branch_id: branch,
      role,
      working_days: [1, 2, 3, 4, 5],
    });
    for (const [id, role, branch] of [
      [staff.cashier, 'cashier', branchA],
      [staff.manager, 'branch_manager', branchA],
      [staff.buyer, 'buyer', branchA],
      [staff.supervisorB, 'supervisor', branchB],
    ] as const) {
      expect((await owner.put(`/restaurant/staff/${id}`).send(team(role, branch))).status).toBe(
        200,
      );
    }
  });

  it('a cashier has no part in buying; each role sees what it may do', async () => {
    expect((await (await api(CASHIER)).get('/supermarket/purchasing/orders')).status).toBe(403);
    const manager = (await (await api(MANAGER)).get('/supermarket/purchasing/options')).body.data;
    expect(manager).toMatchObject({
      can_create: true,
      can_approve: false,
      can_receive: true,
      can_add_supplier: false,
      direct_orders: true,
    });
    expect(manager.warehouses.map((w: { id: string }) => w.id)).toEqual([storeA]);
    const buyer = (await (await api(BUYER)).get('/supermarket/purchasing/options')).body.data;
    expect(buyer).toMatchObject({ can_create: true, can_approve: true, can_add_supplier: false });
    expect(
      (await (await api(OWNER)).get('/supermarket/purchasing/options')).body.data,
    ).toMatchObject({
      can_add_supplier: true,
      direct_orders: true,
    });
    expect(buyer.warehouses).toHaveLength(2);
    const supB = (await (await api(SUPERVISOR_B)).get('/supermarket/purchasing/options')).body.data;
    expect(supB).toMatchObject({ can_create: false, can_receive: true });
    expect(supB.warehouses.map((w: { id: string }) => w.id)).toEqual([storeB]);
  });
});

describe('buying — orders', () => {
  it('a branch manager orders daily goods for their branch without waiting', async () => {
    const manager = await api(MANAGER);
    const r = await manager.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeA,
      lines: [{ product_id: product.milk, quantity: '24' }],
      submit: true,
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      number: 1,
      status: 'approved',
      auto_approved: true,
      total: '720.00',
    });
    milkOrder = r.body.data.id as string;
  });

  it('anything else waits for the owner or a buyer; never for another branch', async () => {
    const manager = await api(MANAGER);
    const r = await manager.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeA,
      expected_on: '2026-12-20',
      lines: [{ product_id: product.rice, quantity: '30', unit_cost: '29.50' }],
      submit: true,
    });
    expect(r.body.data).toMatchObject({
      number: 2,
      status: 'submitted',
      total: '885.00',
      expected_on: '2026-12-20',
    });
    riceOrder = r.body.data.id as string;
    riceLine = r.body.data.lines[0].id as string;
    expect((await manager.post(`/supermarket/purchasing/orders/${riceOrder}/approve`)).status).toBe(
      403,
    );
    const other = await manager.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeB,
      lines: [{ product_id: product.milk, quantity: '5' }],
    });
    expect(other.body.error.fields.warehouse_id).toEqual(['not_found']);
    const half = await manager.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeA,
      lines: [{ product_id: product.rice, quantity: '1.5' }],
    });
    expect(half.body.error.fields['lines.0.quantity']).toEqual(['whole']);
    const approved = await (
      await api(BUYER)
    ).post(`/supermarket/purchasing/orders/${riceOrder}/approve`);
    expect(approved.status).toBe(201);
    expect(approved.body.data).toMatchObject({ status: 'approved', approved_by: 'Bassem Market' });
  });

  it('reorder suggestions count what is on hand and on order', async () => {
    const rows = (
      await (await api(BUYER)).get(`/supermarket/purchasing/reorder?warehouse_id=${storeA}`)
    ).body.data as { product_id: string; suggested: string; on_order: string }[];
    // Rice: minimum 50, 5 on hand, 30 on order → 100 − 5 − 30 = 65. Milk: 4 + 24 on order ≥ 10 → none.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      product_id: product.rice,
      on_order: '30.000',
      suggested: '65.000',
    });
  });
});

describe('buying — receiving', () => {
  it('stock comes in at the ordered cost; damaged goods are refused; a repeat counts once', async () => {
    const manager = await api(MANAGER);
    const body = {
      client_key: key(),
      lines: [
        {
          line_id: riceLine,
          quantity: '20',
          damaged: '2',
          lot_code: 'L-2612',
          expiry_date: '2027-06-30',
        },
      ],
    };
    const first = await manager
      .post(`/supermarket/purchasing/orders/${riceOrder}/receipts`)
      .send(body);
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'partially_received' });
    expect(first.body.data.lines[0]).toMatchObject({
      received: '20.000',
      damaged: '2.000',
      outstanding: '8.000',
    });
    expect(first.body.data.receipts[0].lines[0]).toMatchObject({
      lot_code: 'L-2612',
      expiry_date: '2027-06-30',
    });
    expect(await stockOf(product.rice, storeA)).toBe('25');
    await manager.post(`/supermarket/purchasing/orders/${riceOrder}/receipts`).send(body);
    expect(await stockOf(product.rice, storeA)).toBe('25');
    const cost = await withTenant(prisma, MARKET, (tx) =>
      tx.stockMovement.findFirst({
        where: { referenceType: 'goods_receipt', productId: product.rice },
      }),
    );
    expect(cost?.unitCost?.toString()).toBe('29.5');
  });

  it('never more than is still to come; the rest completes the order', async () => {
    const manager = await api(MANAGER);
    const over = await manager
      .post(`/supermarket/purchasing/orders/${riceOrder}/receipts`)
      .send({ client_key: key(), lines: [{ line_id: riceLine, quantity: '9' }] });
    expect(over.body.error.fields['lines.0.quantity']).toEqual(['too_large']);
    const rest = await manager
      .post(`/supermarket/purchasing/orders/${riceOrder}/receipts`)
      .send({ client_key: key(), lines: [{ line_id: riceLine, quantity: '8' }] });
    expect(rest.body.data.status).toBe('received');
    expect(await stockOf(product.rice, storeA)).toBe('33');
    // Another branch's supervisor does not see it.
    expect(
      (await (await api(SUPERVISOR_B)).get(`/supermarket/purchasing/orders/${riceOrder}`)).status,
    ).toBe(404);
  });
});

describe('buying — supplier bills (the three-way match)', () => {
  it('a bill for what arrived, at the ordered price, is matched and can be paid', async () => {
    const buyer = await api(BUYER);
    const r = await buyer.post(`/supermarket/purchasing/orders/${riceOrder}/bills`).send({
      reference: 'INV-1001',
      bill_date: '2026-12-17',
      lines: [{ line_id: riceLine, quantity: '20', unit_price: '29.50' }],
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'matched', total: '590.00', mismatches: [] });
    matchedBill = r.body.data.id as string;
    const paid = await buyer
      .post(`/supermarket/purchasing/bills/${matchedBill}/pay`)
      .send({ method: 'Bank transfer', reference: 'TRX-55' });
    expect(paid.body.data).toMatchObject({ status: 'paid', payment_method: 'Bank transfer' });
    const again = await buyer.post(`/supermarket/purchasing/orders/${riceOrder}/bills`).send({
      reference: 'INV-1001',
      bill_date: '2026-12-17',
      lines: [{ line_id: riceLine, quantity: '1', unit_price: '29.50' }],
    });
    expect(again.body.error.fields.reference).toEqual(['already_taken']);
    const fraction = await buyer.post(`/supermarket/purchasing/orders/${riceOrder}/bills`).send({
      reference: 'INV-1001b',
      bill_date: '2026-12-17',
      lines: [{ line_id: riceLine, quantity: '1.5', unit_price: '29.50' }],
    });
    expect(fraction.body.error.fields['lines.0.quantity']).toEqual(['whole']);
  });

  it('billing more than arrived, or at another price, waits for approval with a note', async () => {
    const buyer = await api(BUYER);
    const r = await buyer.post(`/supermarket/purchasing/orders/${riceOrder}/bills`).send({
      reference: 'INV-1002',
      bill_date: '2026-12-18',
      lines: [{ line_id: riceLine, quantity: '10', unit_price: '31.00' }],
    });
    expect(r.body.data.status).toBe('needs_review');
    expect(r.body.data.mismatches.map((m: { reason: string }) => m.reason).sort()).toEqual([
      'more_than_received',
      'price_differs',
    ]);
    reviewBill = r.body.data.id as string;
    expect(
      (await buyer.post(`/supermarket/purchasing/bills/${reviewBill}/pay`).send({ method: 'Cash' }))
        .status,
    ).toBe(409);
    expect(
      (
        await (await api(MANAGER))
          .post(`/supermarket/purchasing/bills/${reviewBill}/approve`)
          .send({ note: 'ok ok' })
      ).status,
    ).toBe(403);
    const ok = await buyer
      .post(`/supermarket/purchasing/bills/${reviewBill}/approve`)
      .send({ note: 'Price rise agreed by phone' });
    expect(ok.body.data).toMatchObject({
      status: 'approved',
      approve_note: 'Price rise agreed by phone',
    });
    expect(
      (await buyer.post(`/supermarket/purchasing/bills/${reviewBill}/pay`).send({ method: 'Cash' }))
        .body.data.status,
    ).toBe('paid');
    const list = (await buyer.get('/supermarket/purchasing/bills')).body.data as unknown[];
    expect(list).toHaveLength(2);
  });
});

describe('buying — ending orders, isolation and audit', () => {
  it('cancels only before anything arrives; closes an order partly in', async () => {
    const manager = await api(MANAGER);
    expect(
      (
        await manager
          .post(`/supermarket/purchasing/orders/${riceOrder}/cancel`)
          .send({ reason: 'Too late' })
      ).status,
    ).toBe(409);
    const milkLine = (await manager.get(`/supermarket/purchasing/orders/${milkOrder}`)).body.data
      .lines[0].id as string;
    await manager
      .post(`/supermarket/purchasing/orders/${milkOrder}/receipts`)
      .send({ client_key: key(), lines: [{ line_id: milkLine, quantity: '20' }] });
    const closed = await manager
      .post(`/supermarket/purchasing/orders/${milkOrder}/close`)
      .send({ reason: 'Supplier short' });
    expect(closed.body.data).toMatchObject({ status: 'closed', end_reason: 'Supplier short' });
    const draft = await manager.post('/supermarket/purchasing/orders').send({
      supplier_id: supplier,
      warehouse_id: storeA,
      lines: [{ product_id: product.rice, quantity: '5' }],
    });
    expect(draft.body.data.status).toBe('draft');
    const cancelled = await manager
      .post(`/supermarket/purchasing/orders/${draft.body.data.id as string}/cancel`)
      .send({ reason: 'Ordered by mistake' });
    expect(cancelled.body.data.status).toBe('cancelled');
  });

  it('another company sees nothing; every step is audited', async () => {
    expect(
      (await (await api(OWNER_OTHER)).get(`/supermarket/purchasing/orders/${riceOrder}`)).status,
    ).toBe(404);
    expect(
      ((await (await api(OWNER_OTHER)).get('/supermarket/purchasing/bills')).body.data as unknown[])
        .length,
    ).toBe(0);
    const actions = await withTenant(prisma, MARKET, (tx) =>
      tx.auditLog.findMany({
        where: { entityType: { in: ['purchase_order', 'supplier_bill'] } },
        select: { action: true },
      }),
    );
    const names = new Set(actions.map((a) => a.action));
    for (const a of [
      'PURCHASE_ORDER_CREATED',
      'PURCHASE_ORDER_APPROVED',
      'PURCHASE_ORDER_ENDED',
      'GOODS_RECEIVED',
      'SUPPLIER_BILL_RECORDED',
      'SUPPLIER_BILL_APPROVED',
      'SUPPLIER_BILL_PAID',
    ])
      expect(names.has(a as never)).toBe(true);
    void branchB;
  });
});
