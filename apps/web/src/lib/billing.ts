/**
 * 1to1OS Business — subscription and billing: the shapes /billing returns and
 * the calls the screens make. The API decides access; the screens only draw.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

export type SubscriptionState = 'free' | 'trialing' | 'active' | 'past_due' | 'locked';
export type BillingPeriod = 'monthly' | 'yearly';

export interface SubscriptionInfo {
  readonly billed: boolean;
  readonly state: SubscriptionState | null;
  readonly due_at?: string | null;
  readonly lock_at?: string | null;
  readonly plan_id?: string;
  readonly plan_name_ar?: string;
  readonly plan_name_en?: string;
  readonly features?: readonly string[];
  readonly max_users?: number | null;
  readonly period?: BillingPeriod;
  readonly trial_ends_at?: string | null;
  readonly paid_until?: string | null;
  readonly grace_days?: number;
}

export interface BillingStatus extends SubscriptionInfo {
  readonly can_manage: boolean;
  readonly timezone: string;
}

export interface Plan {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly description_ar: string | null;
  readonly description_en: string | null;
  readonly pricing: 'per_user' | 'flat';
  readonly monthly_price: string;
  readonly yearly_price: string | null;
  readonly currency: string;
  readonly max_users: number | null;
  readonly trial_days: number;
  readonly is_default: boolean;
  readonly active: boolean;
  readonly sort_order: number;
  readonly features: readonly string[];
  readonly free: boolean;
  readonly charge_monthly?: string;
  readonly charge_yearly?: string;
}

export interface Payment {
  readonly id: string;
  readonly plan_id: string;
  readonly plan_name_ar: string | null;
  readonly plan_name_en: string | null;
  readonly period: BillingPeriod;
  readonly users: number;
  readonly amount: string;
  readonly currency: string;
  readonly status: 'pending' | 'paid' | 'failed' | 'canceled';
  readonly method: 'paymob' | 'xpay' | 'manual';
  readonly card_brand: string | null;
  readonly card_last4: string | null;
  readonly period_start: string | null;
  readonly period_end: string | null;
  readonly invoice_number: string | null;
  readonly note: string | null;
  readonly paid_at: string | null;
  readonly created_at: string;
}

export interface BillingSummary {
  readonly company_name: string;
  readonly timezone: string;
  readonly subscription: SubscriptionInfo;
  readonly active_users: number;
  readonly online_payment: boolean;
  readonly provider: 'xpay' | 'paymob' | null;
  readonly plans: readonly Plan[];
  readonly payments: readonly Payment[];
}

/** The plan feature each workspace section needs (mirrors the API's own check). */
export const INDUSTRY_SECTIONS = [
  'supermarket',
  'till',
  'sales',
  'store-day',
  'purchasing',
  'fresh',
  'customers',
  'promotions',
  'online',
  'deliveries',
  'morning',
  'warehouse',
  'inventory',
  'queue',
  'patients',
  'medical-team',
  'gym-desk',
  'gym-classes',
  'gym-door',
  'gym-badge',
  'gym',
  'qr',
] as const;

/** Whether a section is open under this status (unbilled companies see everything). */
export function sectionAllowed(status: BillingStatus | null, section: string): boolean {
  if (!status?.billed) return true;
  if (!(INDUSTRY_SECTIONS as readonly string[]).includes(section)) return true;
  return (status.features ?? []).includes('industry');
}

/** Days from now until `iso` (rounded up); negative once past. */
export function daysUntil(iso: string, now: Date = new Date()): number {
  return Math.ceil((Date.parse(iso) - now.getTime()) / 86_400_000);
}

/** The banner the workspace shows, if any: a trial ending within a week, or a payment overdue. */
export function bannerFor(
  status: BillingStatus | null,
  now: Date = new Date(),
): 'trial' | 'due' | null {
  if (!status?.billed) return null;
  if (status.state === 'past_due') return 'due';
  if (status.state === 'trialing' && status.due_at && daysUntil(status.due_at, now) <= 7)
    return 'trial';
  return null;
}

/** "Save 25%" — the yearly discount against paying monthly, whole percent. */
export function yearlySaving(plan: Pick<Plan, 'monthly_price' | 'yearly_price'>): number {
  const units = (amount: string): bigint =>
    /^\d+\.\d{2}$/.test(amount) ? BigInt(amount.replace('.', '')) : 0n;
  const monthly = units(plan.monthly_price);
  const yearly = units(plan.yearly_price ?? plan.monthly_price);
  if (monthly <= 0n || yearly >= monthly) return 0;
  // Whole percent, half rounded up, in integer arithmetic.
  return Number(((monthly - yearly) * 200n + monthly) / (2n * monthly));
}

export function planName(
  plan: { readonly name_ar?: string | null; readonly name_en?: string | null },
  locale: Locale,
): string {
  return (locale === 'ar' ? plan.name_ar : plan.name_en) ?? plan.name_en ?? plan.name_ar ?? '';
}

export function loadBillingStatus(locale: Locale, signal?: AbortSignal): Promise<BillingStatus> {
  return fetchOne<BillingStatus>('/billing/status', { locale, ...(signal ? { signal } : {}) });
}

export function loadBilling(locale: Locale, signal?: AbortSignal): Promise<BillingSummary> {
  return fetchOne<BillingSummary>('/billing', { locale, ...(signal ? { signal } : {}) });
}

export function startCheckout(
  locale: Locale,
  planId: string,
  period: BillingPeriod,
): Promise<{ readonly payment_id: string; readonly checkout_url: string }> {
  return fetchOne('/billing/checkout', {
    locale,
    method: 'POST',
    body: { plan_id: planId, period },
  });
}

export function switchToFree(locale: Locale, planId: string): Promise<SubscriptionInfo> {
  return fetchOne('/billing/plan', { locale, method: 'POST', body: { plan_id: planId } });
}

export function loadPayment(locale: Locale, id: string, signal?: AbortSignal): Promise<Payment> {
  return fetchOne<Payment>(`/billing/payments/${encodeURIComponent(id)}`, {
    locale,
    ...(signal ? { signal } : {}),
  });
}
