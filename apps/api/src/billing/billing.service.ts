/**
 * The company's side of billing: what plan it is on and whether it is paid,
 * starting a Paymob payment, switching to a free plan, and Paymob's callback.
 *
 * Reading the status is open to every signed-in user (the app shows the
 * banner and the lock screen to everyone); everything else needs
 * `settings.update`, the company administrator's permission.
 *
 * A payment row is written before the customer leaves for Paymob and becomes
 * "paid" only when Paymob's signed callback says so and its amount and
 * currency match the row. The browser's return to the app is never trusted.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Env } from '@ufuq/config';
import { generateId, lookupSubscriptionPaymentCompany, withPlatformContext } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { APP_ENV } from '../app.tokens.js';
import { SystemActorService } from '../attendance/system-actor.service.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  TenantScopedService,
  fieldError,
  notFound,
} from '../company-structure/tenant-scoped.service.js';

import { chargeFor, isFreePlan, piastersToAmount, toPiasters } from './billing-rules.js';
import type { CheckoutDto, SwitchPlanDto } from './billing.dto.js';
import { createIntention, readTransaction, verifyTransactionHmac } from './paymob.js';
import { createCheckoutSession, readEvent, verifyWebhookSignature } from './xpay.js';
import {
  applyPaid,
  countActiveUsers,
  loadSubscription,
  planPrice,
  presentPayment,
  presentPlan,
  presentSubscription,
} from './subscription-core.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function forbidden(): AppException {
  return new AppException(ERROR_CODES.FORBIDDEN, 403);
}

@Injectable()
export class BillingService extends TenantScopedService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(SystemActorService) private readonly systemActor: SystemActorService,
    @Inject(APP_ENV) private readonly env: Env,
  ) {
    super(prisma, audit);
  }

  private async companyOf(
    tx: TenantClient,
    companyId: string,
  ): Promise<{ name: string; timezone: string }> {
    const company = await tx.company.findUnique({
      where: { id: companyId },
      select: { name: true, timezone: true },
    });
    return company ?? { name: '', timezone: 'Africa/Cairo' };
  }

  /** The online payment provider in use: XPay when its keys are set, else Paymob, else none. */
  private provider(): 'xpay' | 'paymob' | null {
    if (this.env.xpay) return 'xpay';
    if (this.env.paymob) return 'paymob';
    return null;
  }

  private canManage(ctx: AuthContext): boolean {
    return ctx.permissions.has('settings.update');
  }

  /** The offered plans for the public pricing section (no tenant: plans are platform data). */
  publicPlans(): Promise<Record<string, unknown>[]> {
    return withPlatformContext(this.prisma, async (tx) => {
      const plans = await tx.subscriptionPlan.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return plans.map((p) => {
        const shown = presentPlan(p, null);
        return {
          id: shown.id,
          name_ar: shown.name_ar,
          name_en: shown.name_en,
          description_ar: shown.description_ar,
          description_en: shown.description_en,
          pricing: shown.pricing,
          monthly_price: shown.monthly_price,
          yearly_price: shown.yearly_price,
          currency: shown.currency,
          max_users: shown.max_users,
          trial_days: shown.trial_days,
          features: shown.features,
          free: shown.free,
        };
      });
    });
  }

  /** The banner and lock screen read this; every signed-in user may. */
  status(ctx: AuthContext): Promise<Record<string, unknown>> {
    return this.tenant(ctx, async (tx) => ({
      ...presentSubscription(await loadSubscription(tx, ctx.companyId), new Date()),
      can_manage: this.canManage(ctx),
      timezone: (await this.companyOf(tx, ctx.companyId)).timezone,
    }));
  }

  /** The "Subscription & billing" page: subscription, plans priced for this company, payments. */
  summary(ctx: AuthContext): Promise<Record<string, unknown>> {
    if (!this.canManage(ctx)) throw forbidden();
    return this.tenant(ctx, async (tx) => {
      const [company, sub, users, plans, payments] = await Promise.all([
        this.companyOf(tx, ctx.companyId),
        loadSubscription(tx, ctx.companyId),
        countActiveUsers(tx, ctx.companyId),
        tx.subscriptionPlan.findMany({
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        }),
        tx.subscriptionPayment.findMany({
          where: { companyId: ctx.companyId, status: { not: 'canceled' } },
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      ]);
      return {
        company_name: company.name,
        timezone: company.timezone,
        subscription: presentSubscription(sub, new Date()),
        active_users: users,
        online_payment: this.provider() !== null,
        provider: this.provider(),
        plans: plans.map((p) => presentPlan(p, users)),
        payments: payments.map(presentPayment),
      };
    });
  }

  payment(ctx: AuthContext, id: string): Promise<Record<string, unknown>> {
    if (!this.canManage(ctx)) throw forbidden();
    return this.tenant(ctx, async (tx) => {
      const row = await tx.subscriptionPayment.findUnique({
        where: { id },
        include: { plan: true },
      });
      if (!row) throw notFound();
      return presentPayment(row);
    });
  }

  /** Start a Paymob payment for a plan and period; answers the checkout link. */
  async checkout(
    ctx: AuthContext,
    dto: CheckoutDto,
    origin: RequestOrigin,
    locale: string = 'en',
  ): Promise<Record<string, unknown>> {
    if (!this.canManage(ctx)) throw forbidden();
    const provider = this.provider();
    if (!provider) throw new AppException(ERROR_CODES.PAYMENT_UNAVAILABLE, 503);

    const prepared = await this.tenant(ctx, async (tx) => {
      const plan = await tx.subscriptionPlan.findUnique({ where: { id: dto.plan_id } });
      if (!plan || !plan.active) throw fieldError({ plan_id: ['not_found'] });
      if (isFreePlan(planPrice(plan))) throw fieldError({ plan_id: ['invalid'] });
      const users = await countActiveUsers(tx, ctx.companyId);
      if (plan.maxUsers !== null && users > plan.maxUsers)
        throw new AppException(ERROR_CODES.PLAN_USER_LIMIT, 409);
      const cents = chargeFor(planPrice(plan), dto.period, users);
      const [user, employee, company] = await Promise.all([
        tx.user.findUnique({
          where: { id: ctx.userId },
          select: { email: true, displayName: true },
        }),
        ctx.callerEmployeeId
          ? tx.employee.findUnique({
              where: { id: ctx.callerEmployeeId },
              select: { firstName: true, lastName: true, phone: true },
            })
          : Promise.resolve(null),
        tx.company.findUnique({ where: { id: ctx.companyId }, select: { name: true } }),
      ]);
      const id = generateId();
      await tx.subscriptionPayment.create({
        data: {
          id,
          companyId: ctx.companyId,
          planId: plan.id,
          period: dto.period,
          users: Math.max(1, users),
          amount: piastersToAmount(cents),
          currency: plan.currency,
          status: 'pending',
          method: provider,
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'SUBSCRIPTION_PAYMENT_STARTED',
        entityType: 'subscription_payment',
        entityId: id,
        newValues: {
          plan_id: plan.id,
          period: dto.period,
          amount: piastersToAmount(cents),
          currency: plan.currency,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      const [first, ...rest] = (user?.displayName ?? '').trim().split(/\s+/);
      return {
        id,
        cents,
        currency: plan.currency,
        itemName: `1to1OS ${plan.nameEn} (${dto.period}) — ${company?.name ?? ''}`,
        billing: {
          firstName: employee?.firstName ?? first ?? '',
          lastName: employee?.lastName ?? rest.join(' '),
          email: user?.email ?? '',
          phone: employee?.phone ?? '',
        },
      };
    });

    const web = this.env.webOrigin.replace(/\/$/, '');
    const returnUrl = `${web}/${locale}/admin/settings/billing/return?payment=${prepared.id}`;
    try {
      if (provider === 'xpay' && this.env.xpay) {
        const session = await createCheckoutSession(this.env.xpay, {
          amountCents: prepared.cents,
          currency: prepared.currency,
          itemName: prepared.itemName,
          redirectUrl: returnUrl,
          metadata: { payment_id: prepared.id, company_id: ctx.companyId },
          customer: {
            name: `${prepared.billing.firstName} ${prepared.billing.lastName}`.trim(),
            email: prepared.billing.email,
            phone: prepared.billing.phone,
          },
          locale: locale === 'ar' ? 'ar' : 'en',
        });
        await this.tenant(ctx, (tx) =>
          tx.subscriptionPayment.update({
            where: { id: prepared.id },
            data: { xpaySessionId: session.sessionId.slice(0, 100) },
          }),
        );
        return { payment_id: prepared.id, checkout_url: session.checkoutUrl };
      }
      const config = this.env.paymob;
      if (!config) throw new Error('no provider');
      const intention = await createIntention(config, {
        amountCents: prepared.cents,
        currency: prepared.currency,
        itemName: prepared.itemName,
        reference: prepared.id,
        billing: prepared.billing,
        notificationUrl: `${web}/api/v1/billing/paymob/webhook`,
        redirectionUrl: returnUrl,
      });
      await this.tenant(ctx, (tx) =>
        tx.subscriptionPayment.update({
          where: { id: prepared.id },
          data: {
            paymobIntentionId: intention.intentionId.slice(0, 100),
            ...(intention.orderId ? { paymobOrderId: BigInt(intention.orderId) } : {}),
          },
        }),
      );
      return { payment_id: prepared.id, checkout_url: intention.checkoutUrl };
    } catch (error) {
      this.logger.error(
        `${provider} checkout failed for payment ${prepared.id}: ${error instanceof Error ? error.message : 'error'}`,
      );
      await this.tenant(ctx, (tx) =>
        tx.subscriptionPayment.update({ where: { id: prepared.id }, data: { status: 'canceled' } }),
      );
      throw new AppException(ERROR_CODES.PAYMENT_UNAVAILABLE, 503);
    }
  }

  /** Move to a free plan (paid plans change only by paying). */
  switchPlan(
    ctx: AuthContext,
    dto: SwitchPlanDto,
    origin: RequestOrigin,
  ): Promise<Record<string, unknown>> {
    if (!this.canManage(ctx)) throw forbidden();
    return this.tenant(ctx, async (tx) => {
      const plan = await tx.subscriptionPlan.findUnique({ where: { id: dto.plan_id } });
      if (!plan || !plan.active) throw fieldError({ plan_id: ['not_found'] });
      if (!isFreePlan(planPrice(plan))) throw fieldError({ plan_id: ['invalid'] });
      if (plan.maxUsers !== null) {
        const used = await tx.user.count({
          where: { companyId: ctx.companyId, status: { in: ['active', 'invited'] } },
        });
        if (used > plan.maxUsers) throw new AppException(ERROR_CODES.PLAN_USER_LIMIT, 409);
      }
      const before = await loadSubscription(tx, ctx.companyId);
      await tx.companySubscription.upsert({
        where: { companyId: ctx.companyId },
        create: { companyId: ctx.companyId, planId: plan.id },
        update: { planId: plan.id, remindedFor: null, remindedDueFor: null },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'SUBSCRIPTION_CHANGED',
        entityType: 'company_subscription',
        entityId: ctx.companyId,
        oldValues: before ? { plan_id: before.planId } : {},
        newValues: { plan_id: plan.id },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return presentSubscription(await loadSubscription(tx, ctx.companyId), new Date());
    });
  }

  /**
   * Paymob's "transaction processed" callback. Answers whether it was
   * applied; a callback with a bad signature is refused (401) and changes
   * nothing. Applying is idempotent: a paid payment stays paid, and the same
   * transaction never extends the period twice.
   */
  async handleCallback(body: unknown, hmac: string): Promise<'applied' | 'ignored'> {
    const config = this.env.paymob ?? null;
    if (!config) throw new AppException(ERROR_CODES.NOT_FOUND, 404);
    const transaction =
      typeof body === 'object' && body !== null ? (body as { obj?: unknown }).obj : undefined;
    if (!transaction || !verifyTransactionHmac(transaction, hmac, config.hmacSecret)) {
      throw new AppException(ERROR_CODES.UNAUTHENTICATED, 401);
    }
    const facts = readTransaction(transaction);
    if (facts.outcome === 'pending' || !facts.reference || !UUID.test(facts.reference))
      return 'ignored';
    const reference = facts.reference;
    const companyId = await withPlatformContext(this.prisma, (tx) =>
      lookupSubscriptionPaymentCompany(tx, reference),
    );
    if (!companyId) return 'ignored';

    return this.audit.withTenant(companyId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:payment:${reference}`}, 0))`;
      const payment = await tx.subscriptionPayment.findUnique({ where: { id: reference } });
      if (!payment || payment.method !== 'paymob' || payment.status === 'paid') return 'ignored';
      const actor = await this.systemActor.resolve(tx, companyId);
      const transactionId = facts.transactionId === null ? null : BigInt(facts.transactionId);

      const fail = async (reason: string): Promise<'applied'> => {
        if (payment.status === 'pending') {
          await tx.subscriptionPayment.update({
            where: { id: payment.id },
            data: { status: 'failed', note: reason.slice(0, 300) },
          });
        }
        await this.audit.record(tx, {
          companyId,
          userId: actor,
          action: 'SUBSCRIPTION_PAYMENT_FAILED',
          entityType: 'subscription_payment',
          entityId: payment.id,
          newValues: {
            reason,
            ...(transactionId ? { transaction_id: transactionId.toString() } : {}),
          },
        });
        return 'applied';
      };

      if (facts.outcome === 'failed') return fail('declined');
      if (
        facts.amountCents !== toPiasters(payment.amount.toString()) ||
        facts.currency !== payment.currency
      ) {
        this.logger.error(`Paymob amount mismatch on payment ${payment.id}`);
        return fail('amount_mismatch');
      }
      if (transactionId) {
        const used = await tx.subscriptionPayment.findUnique({
          where: { paymobTransactionId: transactionId },
          select: { id: true },
        });
        if (used) return 'ignored';
      }
      await applyPaid(
        tx,
        this.audit,
        payment,
        {
          transactionId,
          orderId: facts.orderId === null ? null : BigInt(facts.orderId),
          cardBrand: facts.cardBrand,
          cardLast4: facts.cardLast4,
        },
        actor,
        new Date(),
      );
      return 'applied';
    });
  }

  /**
   * XPay's webhook. Answers whether it changed a payment; a delivery with a
   * bad or stale signature is refused (400) and changes nothing. The payment
   * is found by the metadata we attached, and must match the session we
   * created and its amount; a paid payment stays paid.
   */
  async handleXpayWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): Promise<'applied' | 'ignored'> {
    const config = this.env.xpay ?? null;
    if (!config) throw new AppException(ERROR_CODES.NOT_FOUND, 404);
    if (!verifyWebhookSignature(signature, rawBody, config.webhookSecret)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 400);
    }
    let event: unknown;
    try {
      event = JSON.parse((rawBody as Buffer).toString('utf8'));
    } catch {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 400);
    }
    const facts = readEvent(event);
    const reference = facts.paymentId;
    if (
      facts.outcome === 'other' ||
      facts.outcome === 'pending' ||
      !reference ||
      !UUID.test(reference)
    )
      return 'ignored';
    const companyId = await withPlatformContext(this.prisma, (tx) =>
      lookupSubscriptionPaymentCompany(tx, reference),
    );
    if (!companyId) return 'ignored';

    return this.audit.withTenant(companyId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:payment:${reference}`}, 0))`;
      const payment = await tx.subscriptionPayment.findUnique({ where: { id: reference } });
      if (!payment || payment.method !== 'xpay' || payment.status === 'paid') return 'ignored';
      if (!facts.sessionId || payment.xpaySessionId !== facts.sessionId) return 'ignored';
      const actor = await this.systemActor.resolve(tx, companyId);

      const close = async (
        status: 'failed' | 'canceled',
        reason: string,
      ): Promise<'applied' | 'ignored'> => {
        if (payment.status !== 'pending') return 'ignored';
        await tx.subscriptionPayment.update({
          where: { id: payment.id },
          data: { status, note: reason },
        });
        await this.audit.record(tx, {
          companyId,
          userId: actor,
          action: 'SUBSCRIPTION_PAYMENT_FAILED',
          entityType: 'subscription_payment',
          entityId: payment.id,
          newValues: { reason, provider: 'xpay', session_id: facts.sessionId },
        });
        return 'applied';
      };

      if (facts.outcome === 'expired') return close('canceled', 'expired');
      if (facts.outcome === 'failed') return close('failed', 'declined');
      if (
        facts.amountCents !== toPiasters(payment.amount.toString()) ||
        facts.currency !== payment.currency
      ) {
        this.logger.error(`XPay amount mismatch on payment ${payment.id}`);
        return close('failed', 'amount_mismatch');
      }
      if (facts.paymentIntentId) {
        await tx.subscriptionPayment.update({
          where: { id: payment.id },
          data: { xpayPaymentIntentId: facts.paymentIntentId.slice(0, 100) },
        });
      }
      await applyPaid(tx, this.audit, payment, {}, actor, new Date());
      return 'applied';
    });
  }
}
