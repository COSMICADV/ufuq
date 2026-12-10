/**
 * The pieces of billing both the company's side and the owner's side use:
 * reading a company's subscription and state, recording a payment as paid
 * (which moves the paid period on), and the JSON shapes. Every function runs
 * inside a tenant transaction the caller opened.
 */

import type {
  CompanySubscription,
  SubscriptionPayment,
  SubscriptionPlan,
  TenantClient,
} from '@ufuq/db';

import type { AuditDispatcher } from '../auth/audit-dispatcher.js';

import {
  addDays,
  chargeFor,
  computeState,
  invoiceNumber,
  isFreePlan,
  nextPeriod,
  piastersToAmount,
  toPiasters,
} from './billing-rules.js';
import type { BillingPeriod, StateResult } from './billing-rules.js';

export type PlanRow = SubscriptionPlan;
export type SubscriptionWithPlan = CompanySubscription & { plan: SubscriptionPlan };

export function planPrice(plan: PlanRow): {
  pricing: 'per_user' | 'flat';
  monthlyPrice: string;
  yearlyPrice: string | null;
} {
  return {
    pricing: plan.pricing === 'flat' ? 'flat' : 'per_user',
    monthlyPrice: piastersToAmount(toPiasters(plan.monthlyPrice)),
    yearlyPrice: plan.yearlyPrice === null ? null : piastersToAmount(toPiasters(plan.yearlyPrice)),
  };
}

export function stateOf(sub: SubscriptionWithPlan, now: Date): StateResult {
  return computeState(
    {
      free: isFreePlan(planPrice(sub.plan)),
      trialEndsAt: sub.trialEndsAt,
      paidUntil: sub.paidUntil,
      graceDays: sub.graceDays,
      startedAt: sub.createdAt,
    },
    now,
  );
}

export function loadSubscription(
  tx: TenantClient,
  companyId: string,
): Promise<SubscriptionWithPlan | null> {
  return tx.companySubscription.findUnique({ where: { companyId }, include: { plan: true } });
}

export function countActiveUsers(tx: TenantClient, companyId: string): Promise<number> {
  return tx.user.count({ where: { companyId, status: 'active' } });
}

export function presentPlan(plan: PlanRow, activeUsers: number | null): Record<string, unknown> {
  const price = planPrice(plan);
  return {
    id: plan.id,
    name_ar: plan.nameAr,
    name_en: plan.nameEn,
    description_ar: plan.descriptionAr,
    description_en: plan.descriptionEn,
    pricing: price.pricing,
    monthly_price: price.monthlyPrice,
    yearly_price: price.yearlyPrice,
    currency: plan.currency,
    max_users: plan.maxUsers,
    trial_days: plan.trialDays,
    is_default: plan.isDefault,
    active: plan.active,
    sort_order: plan.sortOrder,
    features: plan.features,
    free: isFreePlan(price),
    ...(activeUsers === null
      ? {}
      : {
          charge_monthly: piastersToAmount(chargeFor(price, 'monthly', activeUsers)),
          charge_yearly: piastersToAmount(chargeFor(price, 'yearly', activeUsers)),
        }),
  };
}

export function presentPayment(
  p: SubscriptionPayment & { plan?: PlanRow },
): Record<string, unknown> {
  return {
    id: p.id,
    plan_id: p.planId,
    plan_name_ar: p.plan?.nameAr ?? null,
    plan_name_en: p.plan?.nameEn ?? null,
    period: p.period,
    users: p.users,
    amount: piastersToAmount(toPiasters(p.amount)),
    currency: p.currency,
    status: p.status,
    method: p.method,
    card_brand: p.cardBrand,
    card_last4: p.cardLast4,
    period_start: p.periodStart?.toISOString() ?? null,
    period_end: p.periodEnd?.toISOString() ?? null,
    invoice_number: p.invoiceNumber,
    note: p.note,
    paid_at: p.paidAt?.toISOString() ?? null,
    created_at: p.createdAt.toISOString(),
  };
}

export function presentSubscription(
  sub: SubscriptionWithPlan | null,
  now: Date,
): Record<string, unknown> {
  if (!sub) return { billed: false, state: null };
  const state = stateOf(sub, now);
  return {
    billed: true,
    state: state.state,
    due_at: state.dueAt?.toISOString() ?? null,
    lock_at: state.lockAt?.toISOString() ?? null,
    plan_id: sub.planId,
    plan_name_ar: sub.plan.nameAr,
    plan_name_en: sub.plan.nameEn,
    features: sub.plan.features,
    max_users: sub.plan.maxUsers,
    period: sub.period,
    trial_ends_at: sub.trialEndsAt?.toISOString() ?? null,
    paid_until: sub.paidUntil?.toISOString() ?? null,
    grace_days: sub.graceDays,
  };
}

export interface PaidExtras {
  readonly transactionId?: bigint | null;
  readonly orderId?: bigint | null;
  readonly cardBrand?: string | null;
  readonly cardLast4?: string | null;
}

/**
 * Record a payment as paid and move the company's paid period on. The plan
 * and billing period become the ones paid for; the new period starts where the
 * current cover ends (or now). Reminders reset for the new due date.
 */
export async function applyPaid(
  tx: TenantClient,
  audit: AuditDispatcher,
  payment: SubscriptionPayment,
  extras: PaidExtras,
  actorId: string,
  now: Date,
  origin: { ipAddress: string | null; userAgent: string | null } = {
    ipAddress: null,
    userAgent: null,
  },
): Promise<SubscriptionPayment> {
  const sub = await tx.companySubscription.findUnique({ where: { companyId: payment.companyId } });
  const span = nextPeriod(
    { trialEndsAt: sub?.trialEndsAt ?? null, paidUntil: sub?.paidUntil ?? null },
    payment.period as BillingPeriod,
    now,
  );
  const paid = await tx.subscriptionPayment.update({
    where: { id: payment.id },
    data: {
      status: 'paid',
      paidAt: now,
      periodStart: span.start,
      periodEnd: span.end,
      invoiceNumber: invoiceNumber(payment.id, now),
      ...(extras.transactionId ? { paymobTransactionId: extras.transactionId } : {}),
      ...(extras.orderId ? { paymobOrderId: extras.orderId } : {}),
      ...(extras.cardBrand ? { cardBrand: extras.cardBrand } : {}),
      ...(extras.cardLast4 ? { cardLast4: extras.cardLast4 } : {}),
    },
  });
  await tx.companySubscription.upsert({
    where: { companyId: payment.companyId },
    create: {
      companyId: payment.companyId,
      planId: payment.planId,
      period: payment.period,
      paidUntil: span.end,
    },
    update: {
      planId: payment.planId,
      period: payment.period,
      paidUntil: span.end,
      remindedFor: null,
      remindedDueFor: null,
    },
  });
  await audit.record(tx, {
    companyId: payment.companyId,
    userId: actorId,
    action: 'SUBSCRIPTION_PAYMENT_PAID',
    entityType: 'subscription_payment',
    entityId: payment.id,
    newValues: {
      amount: piastersToAmount(toPiasters(payment.amount)),
      currency: payment.currency,
      method: payment.method,
      plan_id: payment.planId,
      period: payment.period,
      period_end: span.end.toISOString(),
    },
    ipAddress: origin.ipAddress,
    userAgent: origin.userAgent,
  });
  return paid;
}

/**
 * A newly approved Business company starts on the default plan's trial (if
 * the owner marked a plan as default). No default plan: the company is not
 * billed until the owner assigns one.
 */
export async function startDefaultSubscription(
  tx: TenantClient,
  companyId: string,
  now: Date,
): Promise<void> {
  const plan = await tx.subscriptionPlan.findFirst({ where: { isDefault: true, active: true } });
  if (!plan) return;
  const existing = await tx.companySubscription.findUnique({
    where: { companyId },
    select: { companyId: true },
  });
  if (existing) return;
  await tx.companySubscription.create({
    data: {
      companyId,
      planId: plan.id,
      period: 'monthly',
      trialEndsAt: plan.trialDays > 0 ? addDays(now, plan.trialDays) : null,
    },
  });
}
