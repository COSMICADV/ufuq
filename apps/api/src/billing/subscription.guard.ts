/**
 * The subscription check, run for every signed-in request right after the
 * session is resolved (it reads `authContext`). A company with no
 * subscription row is not billed and passes. Otherwise:
 *
 *   - locked (paid period and grace days both over): only sign-in, billing
 *     and reading the business identity stay open — 402 SUBSCRIPTION_LOCKED;
 *   - a module the plan does not include (the activity modules on the HR
 *     plans): 402 PLAN_FEATURE_REQUIRED.
 *
 * Public routes (no session) are not this guard's concern.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { withTenant } from '@ufuq/db';
import type { PrismaClient } from '@ufuq/db';
import type { Request } from 'express';

import { API_PREFIX } from '../api-prefix.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';

import { areaOf, decideAccess } from './billing-rules.js';
import { loadSubscription, stateOf } from './subscription-core.js';

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const ctx = request.authContext;
    if (!ctx) return true;
    const sub = await withTenant(this.prisma, ctx.companyId, (tx) =>
      loadSubscription(tx, ctx.companyId),
    );
    if (!sub) return true;
    const state = stateOf(sub, new Date()).state;
    const decision = decideAccess(
      areaOf(request.path, API_PREFIX),
      request.method,
      state,
      sub.plan.features,
    );
    if (decision === 'locked') throw new AppException(ERROR_CODES.SUBSCRIPTION_LOCKED, 402);
    if (decision === 'feature') throw new AppException(ERROR_CODES.PLAN_FEATURE_REQUIRED, 402);
    return true;
  }
}
