/**
 * The subscription reminders: a week before a paid period (or trial) ends,
 * and on the day it ends. Hourly BullMQ job like the other schedulers; each
 * reminder is sent once per due date (`reminded_for` / `reminded_due_for`), so
 * a retry or a second instance cannot email twice. Sending is best-effort: a
 * failed email is logged and retried on the next run.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Env } from '@ufuq/config';
import { listSubscriptions, withPlatformContext, withTenant } from '@ufuq/db';
import type { PrismaClient } from '@ufuq/db';
import { isLocale } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { APP_ENV } from '../app.tokens.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { REDIS_CLIENT } from '../common/redis.tokens.js';
import { buildBillingReminderMessage } from '../mail/billing-message.js';
import { MAIL_TRANSPORT } from '../mail/mail-transport.js';
import type { MailTransport } from '../mail/mail-transport.js';

import { reminderDue } from './billing-rules.js';
import { loadSubscription, stateOf } from './subscription-core.js';

export const BILLING_QUEUE = 'billing';
export const REMINDER_JOB = 'billing:reminders';
export const REMINDER_PATTERN = '15 * * * *';

@Injectable()
export class BillingReminderService {
  private readonly logger = new Logger(BillingReminderService.name);

  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
    @Inject(APP_ENV) private readonly env: Env,
  ) {}

  /** Sends what is due now; answers how many emails went out. */
  async run(now: Date = new Date()): Promise<number> {
    const rows = await withPlatformContext(this.prisma, (tx) => listSubscriptions(tx));
    let sent = 0;
    for (const row of rows) {
      if (!row.planId) continue;
      try {
        if (await this.remindOne(row.companyId, now)) sent += 1;
      } catch (error) {
        this.logger.error(
          `Billing reminder for ${row.companyId} failed: ${error instanceof Error ? error.message : 'error'}`,
        );
      }
    }
    return sent;
  }

  private async remindOne(companyId: string, now: Date): Promise<boolean> {
    const plan = await withTenant(this.prisma, companyId, async (tx) => {
      const sub = await loadSubscription(tx, companyId);
      if (!sub) return null;
      const state = stateOf(sub, now);
      const kind = reminderDue(state, sub, now);
      if (!kind || !state.dueAt || !state.lockAt) return null;
      const company = await tx.company.findUnique({
        where: { id: companyId },
        select: { name: true, createdBy: true, defaultLocale: true, timezone: true },
      });
      if (!company) return null;
      // The administrator who registered the company, or else the longest-standing active one.
      const creator = company.createdBy
        ? await tx.user.findFirst({
            where: { id: company.createdBy, status: 'active' },
            select: { email: true, locale: true },
          })
        : null;
      const admin =
        creator ??
        (await tx.user.findFirst({
          where: { companyId, status: 'active', role: { key: 'admin' } },
          orderBy: { createdAt: 'asc' },
          select: { email: true, locale: true },
        }));
      if (!admin) return null;
      const raw = (admin.locale ?? company.defaultLocale).trim();
      const locale: Locale = isLocale(raw) ? raw : 'en';
      return {
        kind,
        dueAt: state.dueAt,
        lockAt: state.lockAt,
        message: buildBillingReminderMessage({
          to: admin.email,
          kind,
          locale,
          webOrigin: this.env.webOrigin,
          companyName: company.name,
          planName: locale === 'ar' ? sub.plan.nameAr : sub.plan.nameEn,
          dueAt: state.dueAt,
          lockAt: state.lockAt,
          timeZone: company.timezone,
        }),
      };
    });
    if (!plan) return false;
    await this.transport.send(plan.message);
    await withTenant(this.prisma, companyId, (tx) =>
      tx.companySubscription.update({
        where: { companyId },
        data:
          plan.kind === 'upcoming' ? { remindedFor: plan.dueAt } : { remindedDueFor: plan.dueAt },
      }),
    );
    return true;
  }
}

@Injectable()
export class BillingScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BillingScheduler.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(BillingReminderService) private readonly reminders: BillingReminderService,
  ) {}

  async onModuleInit(): Promise<void> {
    const connection = this.redis.duplicate({ maxRetriesPerRequest: null });
    this.queue = new Queue(BILLING_QUEUE, { connection });
    this.worker = new Worker(
      BILLING_QUEUE,
      async () => {
        const sent = await this.reminders.run();
        if (sent > 0) this.logger.log(`Billing reminders sent: ${String(sent)}`);
      },
      { connection },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(`Billing job ${job?.id ?? 'unknown'} failed: ${error.message}`);
    });
    await this.queue.upsertJobScheduler(
      REMINDER_JOB,
      { pattern: REMINDER_PATTERN },
      { name: REMINDER_JOB, opts: { removeOnComplete: 100, removeOnFail: 100 } },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
