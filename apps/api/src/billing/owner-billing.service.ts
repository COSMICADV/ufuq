/**
 * The platform owner's billing: the plans and their prices, every Business
 * company's subscription, assigning a plan or trial, and recording a payment
 * received outside Paymob.
 *
 * Plans are platform data (no tenant). The company list crosses tenants, so
 * it goes through the one SECURITY DEFINER function made for it; anything
 * that changes a company runs inside that company's own tenant scope and is
 * audited there, attributed to its system actor (the owner is not a user of
 * the company).
 */

import { Inject, Injectable } from '@nestjs/common';
import { generateId, listSubscriptions, withPlatformContext } from '@ufuq/db';
import type { Prisma, PrismaClient } from '@ufuq/db';

import { SystemActorService } from '../attendance/system-actor.service.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { fieldError, notFound } from '../company-structure/tenant-scoped.service.js';

import {
  addDays,
  chargeFor,
  computeState,
  isFreePlan,
  piastersToAmount,
  toPiasters,
} from './billing-rules.js';
import type { AssignSubscriptionDto, ManualPaymentDto, PlanDto } from './billing.dto.js';
import {
  applyPaid,
  countActiveUsers,
  loadSubscription,
  planPrice,
  presentPayment,
  presentPlan,
  presentSubscription,
} from './subscription-core.js';

@Injectable()
export class OwnerBillingService {
  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(SystemActorService) private readonly systemActor: SystemActorService,
  ) {}

  // -- Plans ------------------------------------------------------------------

  listPlans(): Promise<Record<string, unknown>[]> {
    return withPlatformContext(this.prisma, async (tx) => {
      const plans = await tx.subscriptionPlan.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return plans.map((p) => presentPlan(p, null));
    });
  }

  private planData(dto: PlanDto): Prisma.SubscriptionPlanUncheckedUpdateInput {
    return {
      ...(dto.name_ar !== undefined ? { nameAr: dto.name_ar } : {}),
      ...(dto.name_en !== undefined ? { nameEn: dto.name_en } : {}),
      ...(dto.description_ar !== undefined ? { descriptionAr: dto.description_ar } : {}),
      ...(dto.description_en !== undefined ? { descriptionEn: dto.description_en } : {}),
      ...(dto.pricing !== undefined ? { pricing: dto.pricing } : {}),
      ...(dto.monthly_price !== undefined
        ? { monthlyPrice: piastersToAmount(toPiasters(dto.monthly_price)) }
        : {}),
      ...(dto.yearly_price !== undefined
        ? {
            yearlyPrice:
              dto.yearly_price === null ? null : piastersToAmount(toPiasters(dto.yearly_price)),
          }
        : {}),
      ...(dto.max_users !== undefined ? { maxUsers: dto.max_users } : {}),
      ...(dto.trial_days !== undefined ? { trialDays: dto.trial_days } : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
      ...(dto.sort_order !== undefined ? { sortOrder: dto.sort_order } : {}),
      ...(dto.features !== undefined
        ? { features: Array.from(new Set(['hr', ...dto.features])) }
        : {}),
    };
  }

  createPlan(dto: PlanDto): Promise<Record<string, unknown>> {
    const missing: Record<string, ['required']> = {};
    if (!dto.name_ar) missing.name_ar = ['required'];
    if (!dto.name_en) missing.name_en = ['required'];
    if (dto.monthly_price === undefined) missing.monthly_price = ['required'];
    if (Object.keys(missing).length > 0) throw fieldError(missing);
    return withPlatformContext(this.prisma, async (tx) => {
      const id = generateId();
      if (dto.is_default)
        await tx.subscriptionPlan.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      const created = await tx.subscriptionPlan.create({
        data: {
          ...(this.planData(dto) as Prisma.SubscriptionPlanUncheckedCreateInput),
          id,
          nameAr: dto.name_ar ?? '',
          nameEn: dto.name_en ?? '',
          monthlyPrice: piastersToAmount(toPiasters(dto.monthly_price ?? 0)),
          isDefault: dto.is_default ?? false,
        },
      });
      return presentPlan(created, null);
    });
  }

  updatePlan(id: string, dto: PlanDto): Promise<Record<string, unknown>> {
    return withPlatformContext(this.prisma, async (tx) => {
      const existing = await tx.subscriptionPlan.findUnique({ where: { id } });
      if (!existing) throw notFound();
      if (dto.is_default === true) {
        await tx.subscriptionPlan.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.subscriptionPlan.update({
        where: { id },
        data: {
          ...this.planData(dto),
          ...(dto.is_default !== undefined ? { isDefault: dto.is_default } : {}),
        },
      });
      return presentPlan(updated, null);
    });
  }

  // -- Companies ---------------------------------------------------------------

  async listSubscriptions(): Promise<Record<string, unknown>[]> {
    const now = new Date();
    return withPlatformContext(this.prisma, async (tx) => {
      const [rows, plans] = await Promise.all([
        listSubscriptions(tx),
        tx.subscriptionPlan.findMany(),
      ]);
      const byId = new Map(plans.map((p) => [p.id, p]));
      return rows.map((r) => {
        const plan = r.planId ? byId.get(r.planId) : undefined;
        const state =
          plan && r.planId
            ? computeState(
                {
                  free: isFreePlan(planPrice(plan)),
                  trialEndsAt: r.trialEndsAt,
                  paidUntil: r.paidUntil,
                  graceDays: r.graceDays ?? 7,
                  startedAt: r.subscribedAt ?? now,
                },
                now,
              )
            : null;
        return {
          company_id: r.companyId,
          company_name: r.companyName,
          business_activity: r.businessActivity,
          admin_email: r.adminEmail,
          active_users: r.activeUsers,
          billed: Boolean(plan),
          plan_id: r.planId,
          plan_name_ar: plan?.nameAr ?? null,
          plan_name_en: plan?.nameEn ?? null,
          period: r.period,
          trial_ends_at: r.trialEndsAt?.toISOString() ?? null,
          paid_until: r.paidUntil?.toISOString() ?? null,
          grace_days: r.graceDays,
          state: state?.state ?? null,
          due_at: state?.dueAt?.toISOString() ?? null,
          lock_at: state?.lockAt?.toISOString() ?? null,
          last_paid_at: r.lastPaidAt?.toISOString() ?? null,
          charge_monthly: plan
            ? piastersToAmount(chargeFor(planPrice(plan), 'monthly', r.activeUsers))
            : null,
        };
      });
    });
  }

  private async requireBusinessCompany(companyId: string): Promise<void> {
    const rows = await withPlatformContext(this.prisma, (tx) => listSubscriptions(tx));
    if (!rows.some((r) => r.companyId === companyId)) throw notFound();
  }

  async assign(companyId: string, dto: AssignSubscriptionDto): Promise<Record<string, unknown>> {
    await this.requireBusinessCompany(companyId);
    const now = new Date();
    return this.audit.withTenant(companyId, async (tx) => {
      const plan = await tx.subscriptionPlan.findUnique({ where: { id: dto.plan_id } });
      if (!plan) throw fieldError({ plan_id: ['not_found'] });
      const before = await loadSubscription(tx, companyId);
      const trialEndsAt =
        dto.trial_days === undefined
          ? undefined
          : dto.trial_days === 0
            ? null
            : addDays(now, dto.trial_days);
      const paidUntil =
        dto.paid_until === undefined
          ? undefined
          : dto.paid_until === null
            ? null
            : new Date(dto.paid_until);
      const data = {
        planId: plan.id,
        ...(dto.period !== undefined ? { period: dto.period } : {}),
        ...(trialEndsAt !== undefined ? { trialEndsAt } : {}),
        ...(paidUntil !== undefined ? { paidUntil } : {}),
        ...(dto.grace_days !== undefined ? { graceDays: dto.grace_days } : {}),
        remindedFor: null,
        remindedDueFor: null,
      };
      await tx.companySubscription.upsert({
        where: { companyId },
        create: { companyId, ...data },
        update: data,
      });
      await this.audit.record(tx, {
        companyId,
        userId: await this.systemActor.resolve(tx, companyId),
        action: 'SUBSCRIPTION_CHANGED',
        entityType: 'company_subscription',
        entityId: companyId,
        oldValues: before
          ? {
              plan_id: before.planId,
              trial_ends_at: before.trialEndsAt?.toISOString() ?? null,
              paid_until: before.paidUntil?.toISOString() ?? null,
            }
          : {},
        newValues: {
          plan_id: plan.id,
          trial_ends_at: (trialEndsAt ?? before?.trialEndsAt ?? null)?.toISOString() ?? null,
          paid_until: (paidUntil ?? before?.paidUntil ?? null)?.toISOString() ?? null,
          by: 'platform_owner',
        },
      });
      return presentSubscription(await loadSubscription(tx, companyId), now);
    });
  }

  async manualPayment(companyId: string, dto: ManualPaymentDto): Promise<Record<string, unknown>> {
    await this.requireBusinessCompany(companyId);
    const now = new Date();
    return this.audit.withTenant(companyId, async (tx) => {
      const sub = await loadSubscription(tx, companyId);
      if (!sub) throw fieldError({ plan_id: ['required'] });
      const users = await countActiveUsers(tx, companyId);
      const cents =
        dto.amount === undefined
          ? chargeFor(planPrice(sub.plan), dto.period, users)
          : toPiasters(dto.amount);
      const actor = await this.systemActor.resolve(tx, companyId);
      const id = generateId();
      const payment = await tx.subscriptionPayment.create({
        data: {
          id,
          companyId,
          planId: sub.planId,
          period: dto.period,
          users: Math.max(1, users),
          amount: piastersToAmount(cents),
          currency: sub.plan.currency,
          status: 'pending',
          method: 'manual',
          ...(dto.note ? { note: dto.note } : {}),
        },
      });
      const paid = await applyPaid(tx, this.audit, payment, {}, actor, now);
      return presentPayment(paid);
    });
  }

  async payments(companyId: string): Promise<Record<string, unknown>[]> {
    await this.requireBusinessCompany(companyId);
    return this.audit.withTenant(companyId, async (tx) => {
      const rows = await tx.subscriptionPayment.findMany({
        where: { companyId },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return rows.map(presentPayment);
    });
  }
}
