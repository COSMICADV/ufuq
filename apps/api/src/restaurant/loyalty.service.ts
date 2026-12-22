/**
 * 1to1OS Business — the cafe, phase 3: the stamp card. The owner sets it up
 * (its name, how many stamps for a free item, which menu items count) and
 * corrects a customer's stamps with a note; the till reads a customer's card.
 * Earning, using and giving back happen inside orders (loyalty.ts).
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import { cardIsFull } from './loyalty-rules.js';
import { requireAction, requireOwner, resolveAccess } from './restaurant-access.js';
import type { RestaurantAccess } from './restaurant-access.js';
import type { LoyaltyProgramDto, StampAdjustDto } from './restaurant.dto.js';

export interface LoyaltyProgramPayload {
  readonly program: {
    readonly name: string;
    readonly stamps_needed: number;
    readonly active: boolean;
    readonly item_ids: readonly string[];
  } | null;
}

export interface LoyaltyCardPayload {
  readonly customer_id: string;
  readonly stamps: number;
  /** Null without a stamp card switched on. */
  readonly needed: number | null;
  readonly full: boolean;
  readonly entries: readonly {
    readonly id: string;
    readonly kind: string;
    readonly stamps: number;
    readonly order: { readonly id: string; readonly number: number } | null;
    readonly note: string | null;
    readonly at: string;
  }[];
}

/** The till's staff read the card; the owner sets it up. */
function requireTill(access: RestaurantAccess): void {
  if (access.owner) return requireOwner(access);
  requireAction(access, 'orders.create');
}

@Injectable()
export class LoyaltyService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  private async programPayload(tx: TenantClient): Promise<LoyaltyProgramPayload> {
    const program = await tx.loyaltyProgram.findFirst({
      include: { items: { select: { menuItemId: true } } },
    });
    return {
      program: program
        ? {
            name: program.name,
            stamps_needed: program.stampsNeeded,
            active: program.active,
            item_ids: program.items.map((i) => i.menuItemId),
          }
        : null,
    };
  }

  program(ctx: AuthContext): Promise<LoyaltyProgramPayload> {
    return this.tenant(ctx, async (tx) => {
      requireTill(await resolveAccess(tx, ctx));
      return this.programPayload(tx);
    });
  }

  saveProgram(
    ctx: AuthContext,
    dto: LoyaltyProgramDto,
    origin: RequestOrigin,
  ): Promise<LoyaltyProgramPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const ids = [...new Set(dto.item_ids)];
      const found = await tx.menuItem.findMany({
        where: { id: { in: ids }, archivedAt: null },
        select: { id: true },
      });
      if (found.length !== ids.length) throw fieldError({ item_ids: ['not_found'] });
      if (dto.active && ids.length === 0) throw fieldError({ item_ids: ['required'] });
      const before = await this.programPayload(tx);
      const existing = await tx.loyaltyProgram.findFirst({ select: { id: true } });
      const programId = existing?.id ?? generateId();
      const data = {
        name: dto.name.trim(),
        stampsNeeded: dto.stamps_needed,
        active: dto.active,
        updatedAt: new Date(),
      };
      if (existing) await tx.loyaltyProgram.update({ where: { id: programId }, data });
      else
        await tx.loyaltyProgram.create({
          data: { id: programId, companyId: ctx.companyId, createdBy: ctx.userId, ...data },
        });
      await tx.loyaltyProgramItem.deleteMany({ where: { programId } });
      if (ids.length)
        await tx.loyaltyProgramItem.createMany({
          data: ids.map((menuItemId) => ({ companyId: ctx.companyId, programId, menuItemId })),
        });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'LOYALTY_PROGRAM_CHANGED',
        entityType: 'loyalty_program',
        entityId: programId,
        ...(before.program
          ? {
              oldValues: {
                name: before.program.name,
                stamps_needed: before.program.stamps_needed,
                active: before.program.active,
                items: before.program.item_ids.length,
              },
            }
          : {}),
        newValues: {
          name: data.name,
          stamps_needed: data.stampsNeeded,
          active: data.active,
          items: ids.length,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.programPayload(tx);
    });
  }

  private async cardPayload(tx: TenantClient, customerId: string): Promise<LoyaltyCardPayload> {
    const customer = await tx.storeCustomer.findFirst({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) throw notFound();
    const program = await tx.loyaltyProgram.findFirst({
      select: { id: true, stampsNeeded: true, active: true },
    });
    const card = program
      ? await tx.loyaltyCard.findUnique({
          where: { programId_customerId: { programId: program.id, customerId } },
          include: {
            entries: {
              orderBy: { createdAt: 'desc' },
              take: 20,
              include: { order: { select: { id: true, number: true } } },
            },
          },
        })
      : null;
    const stamps = card?.stamps ?? 0;
    const needed = program?.active ? program.stampsNeeded : null;
    return {
      customer_id: customerId,
      stamps,
      needed,
      full: needed !== null && cardIsFull(stamps, needed),
      entries: (card?.entries ?? []).map((e) => ({
        id: e.id,
        kind: e.kind,
        stamps: e.stamps,
        order: e.order,
        note: e.note,
        at: e.createdAt.toISOString(),
      })),
    };
  }

  card(ctx: AuthContext, customerId: string): Promise<LoyaltyCardPayload> {
    return this.tenant(ctx, async (tx) => {
      requireTill(await resolveAccess(tx, ctx));
      return this.cardPayload(tx, customerId);
    });
  }

  /** The owner corrects a card (a lost paper card, a mistake), with a note. */
  adjust(
    ctx: AuthContext,
    customerId: string,
    dto: StampAdjustDto,
    origin: RequestOrigin,
  ): Promise<LoyaltyCardPayload> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      if (dto.stamps === 0) throw fieldError({ stamps: ['invalid'] });
      const customer = await tx.storeCustomer.findFirst({
        where: { id: customerId },
        select: { id: true },
      });
      if (!customer) throw notFound();
      const program = await tx.loyaltyProgram.findFirst({ select: { id: true } });
      if (!program) throw fieldError({ stamps: ['not_allowed'] });
      const card = await tx.loyaltyCard.upsert({
        where: { programId_customerId: { programId: program.id, customerId } },
        create: { id: generateId(), companyId: ctx.companyId, programId: program.id, customerId },
        update: {},
        select: { id: true, stamps: true },
      });
      // Taking off more than the card holds is refused, not clipped.
      const changed = await tx.loyaltyCard.updateMany({
        where: { id: card.id, stamps: { gte: Math.max(0, -dto.stamps) } },
        data: { stamps: { increment: dto.stamps }, updatedAt: new Date() },
      });
      if (changed.count !== 1) throw fieldError({ stamps: ['invalid'] });
      await tx.loyaltyEntry.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          cardId: card.id,
          kind: 'adjust',
          stamps: dto.stamps,
          note: dto.note.trim(),
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'LOYALTY_STAMPS_ADJUSTED',
        entityType: 'store_customer',
        entityId: customerId,
        oldValues: { stamps: card.stamps },
        newValues: { stamps: card.stamps + dto.stamps, note: dto.note.trim() },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.cardPayload(tx, customerId);
    });
  }
}
