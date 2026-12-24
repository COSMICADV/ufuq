export { createPrismaClient } from './client.js';
export { generateId } from './id.js';
export { withPlatformContext, withTenant, type TenantClient } from './tenant.js';
export {
  lookupInvitationByTokenHash,
  lookupPasswordResetTokenByHash,
  lookupSessionByRefreshTokenHash,
  lookupSessionByTokenHash,
  lookupUsersByEmail,
  type AuthInvitationLookupRow,
  type AuthLoginLookupRow,
  type AuthRefreshSessionLookupRow,
  type AuthResetTokenLookupRow,
  type AuthSessionLookupRow,
} from './auth-lookups.js';
export {
  listActiveCompanyIds,
  listSignupRequests,
  listSubscriptions,
  lookupSubscriptionPaymentCompany,
  type SignupRequestRow,
  type SubscriptionListRow,
  listTestLabPeople,
  listEtaDueCompanyIds,
} from './platform-lookups.js';
export type { TestLabPersonRow } from './platform-lookups.js';
export {
  isQrSlugTaken,
  lookupOnlineShop,
  lookupGymLinks,
  lookupGymInvite,
  lookupQrCodeBySlug,
  lookupQrFileCompany,
} from './qr-lookups.js';

// Re-exported so `apps/api` never imports `@prisma/client` directly — every
// generated model, enum and input type comes from `@ufuq/db`'s public entry
// point instead (DOCUMENT 27 RULE 20).
export * from '@prisma/client';
