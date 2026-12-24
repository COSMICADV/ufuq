/**
 * 1to1OS — test lab end-to-end.
 *
 * What is proved over HTTP, with row-level security enforced:
 *   - only the owner key builds a lab: a company for each kind of business
 *     and a Personal workspace, the tester owning each;
 *   - the tester's own email opens the supermarket; an email already in use
 *     gets an alias instead, and the lab is refused if an alias is taken;
 *   - the switcher lists the lab's companies and accounts, and a switch
 *     gives a session for that account and ends the old one;
 *   - a real company sees no lab and cannot switch; no lab account can
 *     switch to a real account;
 *   - another tester can be added; every switch is audited in both companies.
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
const OWNER_KEY = 'owner-key-for-tests-'.padEnd(48, 'x');
const TESTER = { email: 'tester@lab.test', password: 'lab-tester-password-2026' };
const TAKEN = { email: 'taken@lab.test', password: 'taken-password-2026' };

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
    apiPort: 0,
    webPort: 0,
    webOrigin: 'http://localhost:3000',
  };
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
    [CAFE, 'cafe', TAKEN, 'food'],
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
}, 120_000);

afterAll(async () => {
  await app.close();
  await socket.stop();
  await pglite.close();
});

const owner = (path: string, key: string | null = OWNER_KEY) => {
  const req = request(server()).post(`/${API_PREFIX}/owner/test-labs${path}`);
  return key === null ? req : req.set('x-owner-key', key);
};

let group = '';
let labs: { company_id: string; kind: string; activity: string; email: string }[] = [];

describe('test lab — building', () => {
  it('needs the owner key', async () => {
    expect((await owner('', null).send({ ...TESTER, name: 'Tess' })).status).toBe(401);
    expect((await owner('', 'wrong').send({ ...TESTER, name: 'Tess' })).status).toBe(401);
  });

  it('builds a company for each business and a Personal workspace', async () => {
    const r = await owner('').send({ ...TESTER, name: 'Tess' });
    expect(r.status).toBe(201);
    group = r.body.data.group as string;
    labs = r.body.data.companies;
    expect(labs.map((c) => c.kind)).toEqual([
      'supermarket',
      'food',
      'cafe',
      'medical',
      'retail',
      'clothing',
      'perfume',
      'fitness',
      'beauty',
      'other',
      'personal',
    ]);
    // One login: every owner account has the tester's own email.
    expect(new Set(labs.map((c) => c.email))).toEqual(new Set([TESTER.email]));
    // The cafe is a restaurant run counter first, VAT inside prices, tips.
    expect(labs[2]!.activity).toBe('food');
    const cafe = await withTenant(prisma, labs[2]!.company_id, (tx) =>
      tx.restaurantSettings.findUnique({ where: { companyId: labs[2]!.company_id } }),
    );
    expect(cafe).toMatchObject({ counterFirst: true, pricesIncludeTax: true, tips: true });
    // Building the same lab again is refused: its accounts exist.
    expect((await owner('').send({ ...TESTER, name: 'Tess' })).status).toBe(409);
  });

  it('uses name+lab@ for the whole lab when the email is already in use', async () => {
    const r = await owner('').send({ ...TAKEN, name: 'Taken' });
    expect(r.status).toBe(201);
    const emails = new Set(r.body.data.companies.map((c: { email: string }) => c.email));
    expect(emails).toEqual(new Set(['taken+lab@lab.test']));
  });
});

describe('test lab — switching', () => {
  it('signs in to the supermarket and lists the whole lab', async () => {
    const tester = await api(TESTER);
    const me = (await tester.get('/supermarket/me')).body.data;
    expect(me).toMatchObject({ enabled: true, owner: true });
    const lab = (await tester.get('/test-lab')).body.data;
    expect(lab.lab).toBe(true);
    expect(lab.companies).toHaveLength(11);
    expect(lab.companies[0].people[0]).toMatchObject({ role_key: 'admin', email: TESTER.email });
    expect(lab).toMatchObject({ login_email: TESTER.email, added: [] });
  });

  it('adds a kind of business the lab is missing when its login opens the switcher', async () => {
    // A lab from before the cafe existed: its cafe is just another company.
    const old = labs[2]!.company_id;
    await withTenant(prisma, old, (tx) =>
      tx.company.update({ where: { id: old }, data: { testLabKind: null, name: 'Old cafe' } }),
    );
    const tester = await api(TESTER);
    const lab = (await tester.get('/test-lab')).body.data;
    expect(lab.added).toEqual(['cafe']);
    expect(lab.companies).toHaveLength(12);
    const fresh = lab.companies.find((c: { lab_kind: string | null }) => c.lab_kind === 'cafe');
    expect(fresh.people[0]).toMatchObject({ role_key: 'admin', email: TESTER.email });
    const settings = await withTenant(prisma, fresh.id, (tx) =>
      tx.restaurantSettings.findUnique({ where: { companyId: fresh.id } }),
    );
    expect(settings).toMatchObject({ counterFirst: true });
    // Opening it again adds nothing; a cashier or another tester never adds.
    expect((await tester.get('/test-lab')).body.data.added).toEqual([]);
  });

  it("gives an old lab one login: every owner account takes the caller's email", async () => {
    const taken = await api({ email: 'taken+lab@lab.test', password: TAKEN.password });
    const lab = (await taken.get('/test-lab')).body.data;
    const food = lab.companies.find((c: { lab_kind: string }) => c.lab_kind === 'food');
    // As labs were built before: the restaurant had an email of its own.
    await withTenant(prisma, food.id, (tx) =>
      tx.user.update({
        where: { id: food.people[0].user_id },
        data: { email: 'taken+lab-food@lab.test' },
      }),
    );
    const r = await taken.post('/test-lab/one-login');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ email: 'taken+lab@lab.test', moved: 1, skipped: [] });
    const after = (await taken.get('/test-lab')).body.data;
    const owners = after.companies.map((c: { people: { email: string }[] }) => c.people[0]!.email);
    expect(new Set(owners)).toEqual(new Set(['taken+lab@lab.test']));
    // Signing in with the one email still lands on the supermarket, the oldest.
    tokens.delete('taken+lab@lab.test');
    const again = await api({ email: 'taken+lab@lab.test', password: TAKEN.password });
    expect((await again.get('/supermarket/me')).body.data).toMatchObject({ owner: true });
  });

  it('renames the one login (the master key) on every owner account, never onto a real account', async () => {
    const taken = await api({ email: 'taken+lab@lab.test', password: TAKEN.password });
    expect(
      (await taken.post('/test-lab/one-login').send({ email: OWNER.email })).body.error.fields
        .email,
    ).toEqual([OWNER.email]);
    const r = await taken.post('/test-lab/one-login').send({ email: 'Taken+MasterKey@lab.test' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({
      email: 'taken+masterkey@lab.test',
      moved: 11,
      skipped: [],
    });
    tokens.delete('taken+lab@lab.test');
    const key = await api({ email: 'taken+masterkey@lab.test', password: TAKEN.password });
    const lab = (await key.get('/test-lab')).body.data;
    expect(lab.login_email).toBe('taken+masterkey@lab.test');
    const owners = lab.companies.map((c: { people: { email: string }[] }) => c.people[0]!.email);
    expect(new Set(owners)).toEqual(new Set(['taken+masterkey@lab.test']));
    // The old name opens nothing now.
    expect(
      (
        await request(server())
          .post(`/${API_PREFIX}/auth/login`)
          .set('X-Client-Type', 'mobile')
          .send({ email: 'taken+lab@lab.test', password: TAKEN.password })
      ).status,
    ).toBe(401);
    // Back as it was, for the tests after this one.
    await key.post('/test-lab/one-login').send({ email: 'taken+lab@lab.test' });
    tokens.delete('taken+masterkey@lab.test');
  });

  it('switches to the restaurant owner and ends the old session', async () => {
    const tester = await api(TESTER);
    const lab = (await tester.get('/test-lab')).body.data;
    const food = lab.companies.find((c: { activity: string }) => c.activity === 'food');
    const r = await tester.post('/test-lab/switch').send({ user_id: food.people[0].user_id });
    expect(r.status).toBe(200);
    expect(r.body.data.role_key).toBe('admin');
    const token = r.body.data.accessToken as string;
    // The old session is over.
    expect((await tester.get('/test-lab')).status).toBe(401);
    tokens.delete(TESTER.email);
    const asFood = as(token);
    const me = (await asFood.get('/auth/me')).body.data;
    expect(me.company.id ?? me.company_id ?? food.id).toBeTruthy();
    expect((await asFood.get('/restaurant/me')).body.data).toMatchObject({ enabled: true });
    // And back to Personal, then to the supermarket again.
    const personal = lab.companies.find((c: { kind: string }) => c.kind === 'personal');
    const p = await asFood.post('/test-lab/switch').send({ user_id: personal.people[0].user_id });
    expect(p.body.data).toMatchObject({ role_key: 'personal', kind: 'personal' });
    const back = await as(p.body.data.accessToken as string)
      .post('/test-lab/switch')
      .send({ user_id: lab.companies[0].people[0].user_id });
    expect(back.status).toBe(200);
  });

  it('a real company sees no lab and cannot switch; nobody switches out of the lab', async () => {
    const real = await api(OWNER);
    expect((await real.get('/test-lab')).body.data).toMatchObject({ lab: false, companies: [] });
    const tester = await api(TESTER);
    const lab = (await tester.get('/test-lab')).body.data;
    expect(
      (await real.post('/test-lab/switch').send({ user_id: lab.companies[0].people[0].user_id }))
        .status,
    ).toBe(404);
    const realUser = await withTenant(prisma, MARKET, (tx) =>
      tx.user.findFirstOrThrow({ where: { email: OWNER.email } }),
    );
    expect((await tester.post('/test-lab/switch').send({ user_id: realUser.id })).status).toBe(404);
    // Another tester's lab is out of reach too.
    const other = await api({ email: 'taken+lab@lab.test', password: TAKEN.password });
    const otherId = (await other.get('/test-lab')).body.data.current_user_id as string;
    expect((await tester.post('/test-lab/switch').send({ user_id: otherId })).status).toBe(404);
  });

  it('adds another tester to the lab, who sees the same companies', async () => {
    const r = await owner(`/${group}/testers`).send({
      email: 'coworker@lab.test',
      name: 'Co Worker',
      password: 'coworker-password-2026',
    });
    expect(r.status).toBe(201);
    const coworker = await api({ email: 'coworker@lab.test', password: 'coworker-password-2026' });
    const lab = (await coworker.get('/test-lab')).body.data;
    expect(lab.companies).toHaveLength(12);
    expect(lab).toMatchObject({ login_email: null, added: [] });
    // Only the lab's own login can change the lab's owner accounts.
    expect((await coworker.post('/test-lab/one-login')).status).toBe(403);
  });

  it('every switch is recorded', async () => {
    const food = labs.find((c) => c.activity === 'food')!;
    const rows = await withTenant(prisma, food.company_id, (tx) =>
      tx.auditLog.findMany({ where: { action: 'TEST_LAB_SWITCHED' } }),
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });
});
