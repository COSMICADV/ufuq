/**
 * Supermarket, phase 3: promotions. The owner and buyers set them up (the
 * `prices` action); every till fetches the ones running at its branch and
 * applies them as the server will — see `customer-rules.ts`.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import { loadPromotions, PROMOTION_INCLUDE } from './commerce.js';
import type { PromotionRow } from './commerce.js';
import type { PromotionDto, PromotionsQueryDto } from './promotions.dto.js';
import { allows, requireAction, resolveSupermarket } from './supermarket-access.js';
import { money } from './supermarket-rules.js';

export interface PromotionPayload {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly percent: string | null;
  readonly amount: string | null;
  readonly bundle_qty: number | null;
  readonly bundle_price: string | null;
  readonly buy_qty: number | null;
  readonly get_qty: number | null;
  readonly product_ids: readonly string[];
  readonly branch_ids: readonly string[];
  readonly starts_at: string;
  readonly ends_at: string | null;
  readonly days: readonly number[];
  readonly time_from: string | null;
  readonly time_to: string | null;
  /** scheduled | running | ended */
  readonly status: 'scheduled' | 'running' | 'ended';
}

function payload(row: PromotionRow & { endedAt: Date | null }, now: Date): PromotionPayload {
  const ended = row.endedAt !== null || (row.endsAt !== null && row.endsAt <= now);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    percent: row.percent ? money(row.percent).toString() : null,
    amount: row.amount ? money(row.amount).toString() : null,
    bundle_qty: row.bundleQty,
    bundle_price: row.bundlePrice ? money(row.bundlePrice).toString() : null,
    buy_qty: row.buyQty,
    get_qty: row.getQty,
    product_ids: row.products.map((p) => p.productId),
    branch_ids: row.branches.map((b) => b.branchId),
    starts_at: row.startsAt.toISOString(),
    ends_at: row.endsAt ? row.endsAt.toISOString() : null,
    days: row.days,
    time_from: row.timeFrom,
    time_to: row.timeTo,
    status: ended ? 'ended' : row.startsAt > now ? 'scheduled' : 'running',
  };
}

/** The kind's own numbers, and only those; anything else is refused. */
function fieldsOf(dto: PromotionDto): {
  percent: string | null;
  amount: string | null;
  bundleQty: number | null;
  bundlePrice: string | null;
  buyQty: number | null;
  getQty: number | null;
} {
  const none = {
    percent: null,
    amount: null,
    bundleQty: null,
    bundlePrice: null,
    buyQty: null,
    getQty: null,
  };
  if (dto.kind === 'percent') {
    if (!dto.percent || !(Number(dto.percent) > 0 && Number(dto.percent) < 100))
      throw fieldError({ percent: ['invalid'] });
    return { ...none, percent: dto.percent };
  }
  if (dto.kind === 'amount') {
    if (!dto.amount) throw fieldError({ amount: ['required'] });
    return { ...none, amount: money(dto.amount).toString() };
  }
  if (dto.kind === 'multibuy') {
    if (!dto.bundle_qty) throw fieldError({ bundle_qty: ['required'] });
    if (!dto.bundle_price) throw fieldError({ bundle_price: ['required'] });
    return { ...none, bundleQty: dto.bundle_qty, bundlePrice: money(dto.bundle_price).toString() };
  }
  if (!dto.buy_qty) throw fieldError({ buy_qty: ['required'] });
  if (!dto.get_qty) throw fieldError({ get_qty: ['required'] });
  return { ...none, buyQty: dto.buy_qty, getQty: dto.get_qty };
}

@Injectable()
export class PromotionsService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  list(ctx: AuthContext, query: PromotionsQueryDto): Promise<PromotionPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      if (!access.enabled) throw notFound();
      if (!allows(access, 'prices') && !allows(access, 'fresh'))
        throw new AppException(ERROR_CODES.FORBIDDEN, 403);
      const now = new Date();
      const rows = await tx.storePromotion.findMany({
        where:
          query.history === 'true'
            ? {}
            : { endedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        orderBy: { startsAt: 'desc' },
        take: 300,
        include: PROMOTION_INCLUDE,
      });
      return rows.map((r) => payload(r, now));
    });
  }

  /** The till's promotions: not ended, at its branch; the till checks days and hours itself. */
  forTill(ctx: AuthContext): Promise<PromotionPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveSupermarket(tx, ctx);
      requireAction(access, 'sell');
      const shift = await tx.restaurantShift.findFirst({
        where: { userId: ctx.userId, closedAt: null },
        select: { branchId: true },
      });
      const branchId = shift?.branchId ?? access.branchId;
      const now = new Date();
      const rows = await loadPromotions(tx, branchId, now);
      return rows.map((r) => payload({ ...r, endedAt: null }, now));
    });
  }

  private async check(tx: TenantClient, dto: PromotionDto): Promise<void> {
    const products = await tx.product.count({
      where: { id: { in: dto.product_ids }, deletedAt: null },
    });
    if (products !== new Set(dto.product_ids).size)
      throw fieldError({ product_ids: ['not_found'] });
    const branchIds = dto.branch_ids ?? [];
    if (branchIds.length > 0) {
      const branches = await tx.restaurantBranch.count({ where: { id: { in: branchIds } } });
      if (branches !== new Set(branchIds).size) throw fieldError({ branch_ids: ['not_found'] });
    }
    if (((dto.time_from ?? null) === null) !== ((dto.time_to ?? null) === null))
      throw fieldError({ time_to: ['required'] });
    if (dto.time_from && dto.time_to && dto.time_from >= dto.time_to)
      throw fieldError({ time_to: ['end_before_start'] });
  }

  private async save(
    tx: TenantClient,
    ctx: AuthContext,
    id: string,
    dto: PromotionDto,
    fresh: boolean,
  ): Promise<void> {
    const now = new Date();
    const startsAt = dto.starts_at ? new Date(dto.starts_at) : now;
    const endsAt = dto.ends_at ? new Date(dto.ends_at) : null;
    if (endsAt && endsAt <= startsAt) throw fieldError({ ends_at: ['end_before_start'] });
    const data = {
      name: dto.name.trim(),
      kind: dto.kind,
      ...fieldsOf(dto),
      startsAt,
      endsAt,
      days: [...new Set(dto.days ?? [])].sort(),
      timeFrom: dto.time_from ?? null,
      timeTo: dto.time_to ?? null,
      updatedAt: now,
    };
    if (fresh) {
      await tx.storePromotion.create({
        data: { id, companyId: ctx.companyId, createdBy: ctx.userId, ...data },
      });
    } else {
      await tx.storePromotion.update({ where: { id }, data });
      await tx.storePromotionProduct.deleteMany({ where: { promotionId: id } });
      await tx.storePromotionBranch.deleteMany({ where: { promotionId: id } });
    }
    await tx.storePromotionProduct.createMany({
      data: [...new Set(dto.product_ids)].map((productId) => ({
        promotionId: id,
        productId,
        companyId: ctx.companyId,
      })),
    });
    const branchIds = [...new Set(dto.branch_ids ?? [])];
    if (branchIds.length > 0)
      await tx.storePromotionBranch.createMany({
        data: branchIds.map((branchId) => ({
          promotionId: id,
          branchId,
          companyId: ctx.companyId,
        })),
      });
  }

  private async one(tx: TenantClient, id: string): Promise<PromotionPayload> {
    const row = await tx.storePromotion.findFirst({ where: { id }, include: PROMOTION_INCLUDE });
    if (!row) throw notFound();
    return payload(row, new Date());
  }

  create(ctx: AuthContext, dto: PromotionDto, origin: RequestOrigin): Promise<PromotionPayload> {
    return this.tenant(ctx, async (tx) => {
      requireAction(await resolveSupermarket(tx, ctx), 'prices');
      await this.check(tx, dto);
      const id = generateId();
      await this.save(tx, ctx, id, dto, true);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_PROMOTION_CREATED',
        entityType: 'store_promotion',
        entityId: id,
        newValues: { name: dto.name, kind: dto.kind, products: dto.product_ids.length },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.one(tx, id);
    });
  }

  update(
    ctx: AuthContext,
    id: string,
    dto: PromotionDto,
    origin: RequestOrigin,
  ): Promise<PromotionPayload> {
    return this.tenant(ctx, async (tx) => {
      requireAction(await resolveSupermarket(tx, ctx), 'prices');
      const before = await tx.storePromotion.findFirst({
        where: { id },
        select: { endedAt: true },
      });
      if (!before) throw notFound();
      if (before.endedAt) throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
      await this.check(tx, dto);
      await this.save(tx, ctx, id, dto, false);
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_PROMOTION_UPDATED',
        entityType: 'store_promotion',
        entityId: id,
        newValues: { name: dto.name, kind: dto.kind, products: dto.product_ids.length },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.one(tx, id);
    });
  }

  /** Stop a promotion now (or before it starts). */
  end(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<PromotionPayload> {
    return this.tenant(ctx, async (tx) => {
      requireAction(await resolveSupermarket(tx, ctx), 'prices');
      const before = await tx.storePromotion.findFirst({
        where: { id },
        select: { endedAt: true },
      });
      if (!before) throw notFound();
      if (before.endedAt) throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
      await tx.storePromotion.update({ where: { id }, data: { endedAt: new Date() } });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_PROMOTION_ENDED',
        entityType: 'store_promotion',
        entityId: id,
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.one(tx, id);
    });
  }
}
