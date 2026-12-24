/**
 * Typed wrappers around the QR Studio SECURITY DEFINER functions (the QR Studio
 * migration). A scan arrives with no session, so the public scan page first
 * learns which company a short link or file belongs to here, inside
 * {@link withPlatformContext}, and then does everything else inside that
 * company's own {@link withTenant} scope.
 */

import type { TenantClient } from './tenant.js';

/** The code a short link names, or null when there is none (or its company is not active). */
export async function lookupQrCodeBySlug(
  tx: TenantClient,
  slug: string,
): Promise<{ readonly id: string; readonly companyId: string } | null> {
  const rows = await tx.$queryRaw<
    { id: string; company_id: string }[]
  >`SELECT id, company_id FROM qr_lookup_slug(${slug})`;
  const row = rows[0];
  return row === undefined ? null : { id: row.id, companyId: row.company_id };
}

/** The company holding an uploaded QR file, or null. */
export async function lookupQrFileCompany(tx: TenantClient, id: string): Promise<string | null> {
  const rows = await tx.$queryRaw<
    { company_id: string }[]
  >`SELECT company_id FROM qr_lookup_file(${id}::uuid)`;
  return rows[0]?.company_id ?? null;
}

/** Whether any company already uses this short link. */
export async function isQrSlugTaken(tx: TenantClient, slug: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ taken: boolean }[]>`SELECT qr_slug_taken(${slug}) AS taken`;
  return rows[0]?.taken === true;
}

/** Phase 4: the company and branch of an enabled online order page, or null. */
export async function lookupOnlineShop(
  tx: TenantClient,
  slug: string,
): Promise<{ readonly companyId: string; readonly branchId: string } | null> {
  const rows = await tx.$queryRaw<
    { company_id: string; branch_id: string }[]
  >`SELECT company_id, branch_id FROM online_shop_lookup(${slug})`;
  const row = rows[0];
  return row === undefined ? null : { companyId: row.company_id, branchId: row.branch_id };
}

/** The gyms a login is a member of (gym_links_for_user, SECURITY DEFINER). */
export async function lookupGymLinks(
  tx: TenantClient,
  userId: string,
): Promise<
  readonly { readonly companyId: string; readonly customerId: string; readonly gymName: string }[]
> {
  const rows = await tx.$queryRaw<
    { company_id: string; customer_id: string; gym_name: string }[]
  >`SELECT company_id, customer_id, gym_name FROM gym_links_for_user(${userId}::uuid)`;
  return rows.map((r) => ({
    companyId: r.company_id,
    customerId: r.customer_id,
    gymName: r.gym_name,
  }));
}

/** The gym an invite token's SHA-256 belongs to (gym_invite_lookup, SECURITY DEFINER). */
export async function lookupGymInvite(
  tx: TenantClient,
  tokenHash: string,
): Promise<{ readonly companyId: string; readonly gymName: string } | null> {
  const rows = await tx.$queryRaw<
    { company_id: string; gym_name: string }[]
  >`SELECT company_id, gym_name FROM gym_invite_lookup(${tokenHash})`;
  const row = rows[0];
  return row === undefined ? null : { companyId: row.company_id, gymName: row.gym_name };
}
