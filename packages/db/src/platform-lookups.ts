/**
 * Typed wrapper around `platform_list_active_company_ids`, the SECURITY
 * DEFINER function defined in the Phase 6 critical-fix migration.
 *
 * Background work that runs for every company — the nightly attendance run
 * first — starts with no tenant bound, and row-level security answers "which
 * companies are there?" with nothing (see `tenant.ts`). This is the one
 * sanctioned way to ask it: an explicit, greppable call (DOCUMENT 09 §7) that
 * returns ids and nothing else. Whatever the caller then needs about a company
 * it reads inside that company's own {@link withTenant} scope.
 *
 * Call it inside {@link withPlatformContext}; it is for platform-level jobs,
 * never for request handling.
 */

import type { TenantClient } from './tenant.js';

/** Active, non-deleted companies, in id order. */
export async function listActiveCompanyIds(tx: TenantClient): Promise<readonly string[]> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM platform_list_active_company_ids()`;
  return rows.map((row) => row.id);
}

/** One public sign-up, as the platform owner's review page shows it. */
export interface SignupRequestRow {
  readonly companyId: string;
  readonly companyName: string;
  readonly employeeCountRange: string | null;
  /** The activity chosen on the Business page, and Medical's sub-type. */
  readonly businessActivity: string | null;
  readonly businessSubtype: string | null;
  readonly status: 'pending_approval' | 'active' | 'rejected';
  readonly createdAt: Date;
  readonly reviewedAt: Date | null;
  readonly adminName: string | null;
  readonly adminEmail: string;
  readonly adminPhone: string | null;
}

/**
 * Wrapper around `platform_list_signup_requests` (the sign-up approval
 * migration): pending sign-ups first, then ones already reviewed. Call it
 * inside {@link withPlatformContext}, and only behind the owner key check.
 */
export async function listSignupRequests(tx: TenantClient): Promise<readonly SignupRequestRow[]> {
  const rows = await tx.$queryRaw<
    {
      company_id: string;
      company_name: string;
      employee_count_range: string | null;
      business_activity: string | null;
      business_subtype: string | null;
      status: string;
      created_at: Date;
      reviewed_at: Date | null;
      admin_name: string | null;
      admin_email: string;
      admin_phone: string | null;
    }[]
  >`SELECT * FROM platform_list_signup_requests()`;
  return rows.map((r) => ({
    companyId: r.company_id,
    companyName: r.company_name,
    employeeCountRange: r.employee_count_range,
    businessActivity: r.business_activity,
    businessSubtype: r.business_subtype,
    status: r.status as SignupRequestRow['status'],
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at,
    adminName: r.admin_name,
    adminEmail: r.admin_email,
    adminPhone: r.admin_phone,
  }));
}

/** One active Business company and its subscription, as the owner's billing page lists it. */
export interface SubscriptionListRow {
  readonly companyId: string;
  readonly companyName: string;
  readonly businessActivity: string | null;
  readonly planId: string | null;
  readonly period: string | null;
  readonly trialEndsAt: Date | null;
  readonly paidUntil: Date | null;
  readonly graceDays: number | null;
  readonly activeUsers: number;
  readonly lastPaidAt: Date | null;
  readonly adminEmail: string | null;
  readonly subscribedAt: Date | null;
}

/**
 * Wrapper around `platform_list_subscriptions` (the business billing
 * migration). Call it inside {@link withPlatformContext}, only behind the
 * owner key check or from the billing reminder job.
 */
export async function listSubscriptions(tx: TenantClient): Promise<readonly SubscriptionListRow[]> {
  const rows = await tx.$queryRaw<
    {
      company_id: string;
      company_name: string;
      business_activity: string | null;
      plan_id: string | null;
      period: string | null;
      trial_ends_at: Date | null;
      paid_until: Date | null;
      grace_days: number | null;
      active_users: bigint;
      last_paid_at: Date | null;
      admin_email: string | null;
      subscribed_at: Date | null;
    }[]
  >`SELECT * FROM platform_list_subscriptions()`;
  return rows.map((r) => ({
    companyId: r.company_id,
    companyName: r.company_name,
    businessActivity: r.business_activity,
    planId: r.plan_id,
    period: r.period,
    trialEndsAt: r.trial_ends_at,
    paidUntil: r.paid_until,
    graceDays: r.grace_days,
    activeUsers: Number(r.active_users),
    lastPaidAt: r.last_paid_at,
    adminEmail: r.admin_email,
    subscribedAt: r.subscribed_at,
  }));
}

/** The company a subscription payment belongs to (Paymob's callback carries only the payment id). */
export async function lookupSubscriptionPaymentCompany(
  tx: TenantClient,
  paymentId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<
    { company_id: string | null }[]
  >`SELECT platform_subscription_payment_company(${paymentId}::uuid) AS company_id`;
  return rows[0]?.company_id ?? null;
}

/** One account in a test lab, as the switcher lists it. */
export interface TestLabPersonRow {
  readonly companyId: string;
  readonly companyName: string;
  readonly companyKind: string;
  readonly businessActivity: string | null;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roleKey: string;
  readonly staffRole: string | null;
  /** The kind of business the company stands for in the lab; null if unknown. */
  readonly labKind: string | null;
  /** This account made the company: the lab's own login for it. */
  readonly companyOwner: boolean;
}

/**
 * Wrapper around `platform_test_lab_people` (the test-lab migration): every
 * active account of every active company in one lab. Call it inside
 * {@link withPlatformContext}, and only for a lab the caller's own company
 * belongs to.
 */
export async function listTestLabPeople(
  tx: TenantClient,
  group: string,
): Promise<readonly TestLabPersonRow[]> {
  const rows = await tx.$queryRaw<
    {
      company_id: string;
      company_name: string;
      company_kind: string;
      business_activity: string | null;
      user_id: string;
      email: string;
      display_name: string;
      role_key: string;
      staff_role: string | null;
      test_lab_kind: string | null;
      company_owner: boolean | null;
    }[]
  >`SELECT * FROM platform_test_lab_people(${group}::uuid)`;
  return rows.map((r) => ({
    companyId: r.company_id,
    companyName: r.company_name,
    companyKind: r.company_kind,
    businessActivity: r.business_activity,
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
    roleKey: r.role_key,
    staffRole: r.staff_role,
    labKind: r.test_lab_kind,
    companyOwner: r.company_owner === true,
  }));
}

/**
 * Wrapper around `platform_eta_due_company_ids` (supermarket phase 3): the
 * companies with e-receipts waiting to be sent. Call it inside
 * {@link withPlatformContext}, only from the e-receipt job.
 */
export async function listEtaDueCompanyIds(tx: TenantClient): Promise<readonly string[]> {
  const rows = await tx.$queryRaw<
    { company_id: string }[]
  >`SELECT company_id FROM platform_eta_due_company_ids()`;
  return rows.map((r) => r.company_id);
}
