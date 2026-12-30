/**
 * E-receipts to the Egyptian Tax Authority, for every business that sells
 * from a till: shops (supermarket phase 3) and restaurants and cafes.
 *
 * The owner turns e-receipts on with the company's tax registration number,
 * trade name, activity code and API client, and registers each branch's POS
 * (its serial and pre-shared key, as the tax authority issued them). From
 * then on every sale and return is issued as a receipt (see `commerce.ts`, and
 * `restaurant/order-receipts.ts` for orders)
 * and this service's runner sends what is queued, a batch per POS, retrying
 * with growing gaps. Secrets are written once and never returned.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { listEtaDueCompanyIds, withPlatformContext, withTenant } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import { REDIS_CLIENT } from '../common/redis.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { requireOwner, resolvePosAccess } from '../restaurant/restaurant-access.js';
import { RESTAURANT_ACTIVITY } from '../restaurant/restaurant-rules.js';

import { ETA_HOSTS, ETA_MAX_ATTEMPTS, nextAttempt } from './eta-rules.js';
import type { EtaPosDto, EtaReceiptsQueryDto, EtaSettingsDto } from './eta.dto.js';

/** How the runner reaches the tax authority; replaced in tests. */
export const ETA_FETCH = Symbol('ufuq.eta.fetch');
export type EtaFetch = typeof fetch;

export interface EtaSettingsPayload {
  readonly enabled: boolean;
  readonly environment: string;
  readonly rin: string | null;
  readonly trade_name: string | null;
  readonly activity_code: string | null;
  readonly item_type: string;
  readonly default_item_code: string | null;
  readonly client_id: string | null;
  readonly has_secret: boolean;
  readonly pos: readonly {
    readonly branch_id: string;
    readonly branch_name: string;
    readonly configured: boolean;
    readonly branch_code: string | null;
    readonly governate: string | null;
    readonly region_city: string | null;
    readonly street: string | null;
    readonly building_number: string | null;
    readonly device_serial: string | null;
    readonly os_version: string | null;
    readonly model_framework: string | null;
    readonly has_key: boolean;
  }[];
  readonly counts: Readonly<Record<string, number>>;
}

export interface EtaReceiptPayload {
  readonly id: string;
  /** The store sale, or the restaurant order, it reports: one of the two. */
  readonly sale_id: string | null;
  readonly order_id: string | null;
  readonly branch: string;
  readonly type: string;
  readonly receipt_number: string;
  readonly uuid: string;
  readonly status: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly submitted_at: string | null;
}

@Injectable()
export class EtaService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  private async payload(tx: TenantClient, companyId: string): Promise<EtaSettingsPayload> {
    const s = await tx.etaSettings.findUnique({ where: { companyId } });
    const branches = await tx.restaurantBranch.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, etaPos: true },
    });
    const grouped = await tx.etaReceipt.groupBy({ by: ['status'], _count: { _all: true } });
    return {
      enabled: s?.enabled ?? false,
      environment: s?.environment ?? 'preprod',
      rin: s?.rin ?? null,
      trade_name: s?.tradeName ?? null,
      activity_code: s?.activityCode ?? null,
      item_type: s?.itemType ?? 'EGS',
      default_item_code: s?.defaultItemCode ?? null,
      client_id: s?.clientId ?? null,
      has_secret: Boolean(s?.clientSecret),
      pos: branches.map((b) => ({
        branch_id: b.id,
        branch_name: b.name,
        configured: b.etaPos !== null,
        branch_code: b.etaPos?.branchCode ?? null,
        governate: b.etaPos?.governate ?? null,
        region_city: b.etaPos?.regionCity ?? null,
        street: b.etaPos?.street ?? null,
        building_number: b.etaPos?.buildingNumber ?? null,
        device_serial: b.etaPos?.deviceSerial ?? null,
        os_version: b.etaPos?.osVersion ?? null,
        model_framework: b.etaPos?.modelFramework ?? null,
        has_key: Boolean(b.etaPos?.preSharedKey),
      })),
      counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])),
    };
  }

  settings(ctx: AuthContext): Promise<EtaSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolvePosAccess(tx, ctx), true);
      return this.payload(tx, ctx.companyId);
    });
  }

  updateSettings(
    ctx: AuthContext,
    dto: EtaSettingsDto,
    origin: RequestOrigin,
  ): Promise<EtaSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolvePosAccess(tx, ctx);
      requireOwner(access, true);
      const before = await tx.etaSettings.findUnique({ where: { companyId: ctx.companyId } });
      const value = <T>(given: T | undefined, current: T): T =>
        given === undefined ? current : given;
      const next = {
        enabled: value(dto.enabled, before?.enabled ?? false),
        environment: value(dto.environment, before?.environment ?? 'preprod'),
        rin: value(dto.rin, before?.rin ?? null),
        tradeName: value(dto.trade_name, before?.tradeName ?? null),
        activityCode: value(dto.activity_code, before?.activityCode ?? null),
        itemType: value(dto.item_type, before?.itemType ?? 'EGS'),
        defaultItemCode: value(dto.default_item_code, before?.defaultItemCode ?? null),
        clientId: value(dto.client_id, before?.clientId ?? null),
        // A secret is replaced only when a new one is given.
        clientSecret: dto.client_secret ? dto.client_secret : (before?.clientSecret ?? null),
      };
      if (next.enabled) {
        const missing = (
          [
            ['rin', next.rin],
            ['trade_name', next.tradeName],
            ['activity_code', next.activityCode],
            ['client_id', next.clientId],
            ['client_secret', next.clientSecret],
            // Service, delivery and dishes without a code of their own are sold under it.
            ...(access.activity === RESTAURANT_ACTIVITY
              ? ([['default_item_code', next.defaultItemCode]] as const)
              : []),
          ] as const
        ).filter(([, v]) => !v);
        if (missing.length > 0)
          throw fieldError(Object.fromEntries(missing.map(([k]) => [k, ['required' as const]])));
      }
      await tx.etaSettings.upsert({
        where: { companyId: ctx.companyId },
        create: { companyId: ctx.companyId, ...next, updatedBy: ctx.userId },
        update: { ...next, updatedBy: ctx.userId, updatedAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ETA_SETTINGS_CHANGED',
        entityType: 'eta_settings',
        entityId: ctx.companyId,
        oldValues: { enabled: before?.enabled ?? false, environment: before?.environment ?? null },
        newValues: {
          enabled: next.enabled,
          environment: next.environment,
          rin: next.rin,
          secret_changed: Boolean(dto.client_secret),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.payload(tx, ctx.companyId);
    });
  }

  putPos(
    ctx: AuthContext,
    branchId: string,
    dto: EtaPosDto,
    origin: RequestOrigin,
  ): Promise<EtaSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolvePosAccess(tx, ctx), true);
      const branch = await tx.restaurantBranch.findFirst({
        where: { id: branchId, archivedAt: null },
        select: { id: true },
      });
      if (!branch) throw notFound();
      const data = {
        branchCode: dto.branch_code,
        governate: dto.governate,
        regionCity: dto.region_city,
        street: dto.street,
        buildingNumber: dto.building_number,
        deviceSerial: dto.device_serial,
        osVersion: dto.os_version ?? 'web',
        modelFramework: dto.model_framework ?? '1',
        ...(dto.pre_shared_key ? { preSharedKey: dto.pre_shared_key } : {}),
        updatedAt: new Date(),
      };
      await tx.etaPos.upsert({
        where: { branchId },
        create: { branchId, companyId: ctx.companyId, ...data },
        update: data,
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ETA_POS_CHANGED',
        entityType: 'restaurant_branch',
        entityId: branchId,
        newValues: {
          branch_code: dto.branch_code,
          device_serial: dto.device_serial,
          key_changed: Boolean(dto.pre_shared_key),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.payload(tx, ctx.companyId);
    });
  }

  receipts(ctx: AuthContext, query: EtaReceiptsQueryDto): Promise<EtaReceiptPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolvePosAccess(tx, ctx), true);
      const rows = await tx.etaReceipt.findMany({
        where: query.status ? { status: query.status } : {},
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: { branch: { select: { name: true } } },
      });
      return rows.map((r) => ({
        id: r.id,
        sale_id: r.saleId,
        order_id: r.orderId,
        branch: r.branch.name,
        type: r.receiptType,
        receipt_number: r.receiptNumber,
        uuid: r.uuid,
        status: r.status,
        attempts: r.attempts,
        last_error: r.lastError,
        created_at: r.createdAt.toISOString(),
        submitted_at: r.submittedAt ? r.submittedAt.toISOString() : null,
      }));
    });
  }

  /** Send a failed or refused receipt again, now. */
  retry(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<EtaSettingsPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolvePosAccess(tx, ctx), true);
      const row = await tx.etaReceipt.findFirst({ where: { id }, select: { status: true } });
      if (!row) throw notFound();
      if (row.status !== 'failed' && row.status !== 'invalid')
        throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
      await tx.etaReceipt.update({
        where: { id },
        data: { status: 'queued', attempts: 0, nextAttemptAt: new Date(), lastError: null },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ETA_RETRIED',
        entityType: 'eta_receipt',
        entityId: id,
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.payload(tx, ctx.companyId);
    });
  }
}

// ---------------------------------------------------------------------------
// The runner: send what is queued
// ---------------------------------------------------------------------------

interface Token {
  readonly value: string;
  readonly expiresAt: number;
}

function short(text: string): string {
  return text.replace(/\s+/g, ' ').slice(0, 1000);
}

@Injectable()
export class EtaRunner {
  private readonly logger = new Logger(EtaRunner.name);
  private readonly tokens = new Map<string, Token>();

  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
    @Inject(ETA_FETCH) private readonly http: EtaFetch,
  ) {}

  async runAll(): Promise<void> {
    const companies = await withPlatformContext(this.prisma, (tx) => listEtaDueCompanyIds(tx));
    for (const companyId of companies) {
      try {
        await this.runCompany(companyId);
      } catch (error) {
        this.logger.error(`e-receipts for ${companyId}: ${(error as Error).message}`);
      }
    }
  }

  async runCompany(companyId: string): Promise<void> {
    const work = await withTenant(this.prisma, companyId, async (tx) => {
      const settings = await tx.etaSettings.findUnique({ where: { companyId } });
      if (!settings?.enabled || !settings.clientId || !settings.clientSecret) return null;
      const due = await tx.etaReceipt.findMany({
        where: { status: { in: ['queued'] }, nextAttemptAt: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: { id: true, branchId: true, uuid: true, document: true, attempts: true },
      });
      const pos = await tx.etaPos.findMany({
        where: { branchId: { in: due.map((d) => d.branchId) } },
      });
      return { settings, due, pos };
    });
    if (!work || work.due.length === 0) return;
    const hosts =
      work.settings.environment === 'production' ? ETA_HOSTS.production : ETA_HOSTS.preprod;
    for (const pos of work.pos) {
      const mine = work.due.filter((d) => d.branchId === pos.branchId);
      for (let i = 0; i < mine.length; i += 50) {
        const batch = mine.slice(i, i + 50);
        await this.send(companyId, hosts, work.settings, pos, batch);
      }
    }
  }

  private async token(
    companyId: string,
    identity: string,
    settings: { clientId: string | null; clientSecret: string | null },
    pos: {
      branchId: string;
      deviceSerial: string;
      osVersion: string;
      modelFramework: string;
      preSharedKey: string | null;
    },
  ): Promise<string> {
    const key = `${companyId}:${pos.branchId}`;
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
    const response = await this.http(`${identity}/connect/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        posserial: pos.deviceSerial,
        pososversion: pos.osVersion,
        posmodelframework: pos.modelFramework,
        presharedkey: pos.preSharedKey ?? '',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: settings.clientId ?? '',
        client_secret: settings.clientSecret ?? '',
      }).toString(),
    });
    if (!response.ok)
      throw new Error(`token ${String(response.status)}: ${short(await response.text())}`);
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error('token: no access_token');
    this.tokens.set(key, {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    });
    return body.access_token;
  }

  private async send(
    companyId: string,
    hosts: { identity: string; api: string },
    settings: { clientId: string | null; clientSecret: string | null },
    pos: {
      branchId: string;
      deviceSerial: string;
      osVersion: string;
      modelFramework: string;
      preSharedKey: string | null;
    },
    batch: readonly { id: string; uuid: string; document: string; attempts: number }[],
  ): Promise<void> {
    const now = new Date();
    let outcome: Map<string, { status: string; error: string | null; submission: string | null }>;
    try {
      const token = await this.token(companyId, hosts.identity, settings, pos);
      // The documents are sent exactly as stored: their UUIDs hash this text.
      const response = await this.http(`${hosts.api}/api/v1/receiptsubmissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: `{"receipts":[${batch.map((b) => b.document).join(',')}]}`,
      });
      const text = await response.text();
      if (response.status === 401) this.tokens.delete(`${companyId}:${pos.branchId}`);
      if (!response.ok && response.status !== 202)
        throw new Error(`submit ${String(response.status)}: ${short(text)}`);
      const body = JSON.parse(text || '{}') as {
        submissionId?: string;
        submissionUUID?: string;
        acceptedDocuments?: { uuid: string }[];
        rejectedDocuments?: { uuid: string; error?: unknown }[];
      };
      const submission = body.submissionUUID ?? body.submissionId ?? null;
      outcome = new Map();
      for (const a of body.acceptedDocuments ?? [])
        outcome.set(a.uuid, { status: 'submitted', error: null, submission });
      for (const r of body.rejectedDocuments ?? [])
        outcome.set(r.uuid, {
          status: 'invalid',
          error: short(JSON.stringify(r.error ?? {})),
          submission,
        });
    } catch (error) {
      // Not reached, or refused as a whole: try again later.
      const message = short((error as Error).message);
      await withTenant(this.prisma, companyId, async (tx) => {
        for (const b of batch) {
          const attempts = b.attempts + 1;
          await tx.etaReceipt.update({
            where: { id: b.id },
            data: {
              attempts,
              lastError: message,
              status: attempts >= ETA_MAX_ATTEMPTS ? 'failed' : 'queued',
              nextAttemptAt: nextAttempt(attempts, now),
            },
          });
        }
      });
      return;
    }
    await withTenant(this.prisma, companyId, async (tx) => {
      for (const b of batch) {
        const result = outcome.get(b.uuid);
        await tx.etaReceipt.update({
          where: { id: b.id },
          data: result
            ? {
                status: result.status,
                lastError: result.error,
                submissionUuid: result.submission,
                submittedAt: now,
                attempts: b.attempts + 1,
              }
            : {
                attempts: b.attempts + 1,
                lastError: 'not in the response',
                nextAttemptAt: nextAttempt(b.attempts + 1, now),
              },
        });
      }
    });
  }
}

export const ETA_QUEUE = 'supermarket-eta';
export const ETA_JOB = 'supermarket:eta-submit';

/** Every minute: send what is queued. */
@Injectable()
export class EtaScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EtaScheduler.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(EtaRunner) private readonly runner: EtaRunner,
  ) {}

  async onModuleInit(): Promise<void> {
    const connection = this.redis.duplicate({ maxRetriesPerRequest: null });
    this.queue = new Queue(ETA_QUEUE, { connection });
    this.worker = new Worker(
      ETA_QUEUE,
      async () => {
        await this.runner.runAll();
      },
      { connection },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(`e-receipt job ${job?.id ?? 'unknown'} failed: ${error.message}`);
    });
    await this.queue.upsertJobScheduler(
      ETA_JOB,
      { pattern: '* * * * *' },
      { name: ETA_JOB, opts: { removeOnComplete: 50, removeOnFail: 50 } },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
