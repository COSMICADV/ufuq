/**
 * The cafe, phase 3: the stamp card inside an order's own transaction —
 * using a full card, earning on payment, and giving back on cancel.
 * Card changes are single conditional updates, so two tills can never spend
 * the same stamps twice.
 */
import { generateId } from '@ufuq/db';
import type { TenantClient } from '@ufuq/db';

import type { AuthContext } from '../auth/auth-context.js';
import type { AuditDispatcher } from '../auth/audit-dispatcher.js';
import { fieldError } from '../company-structure/tenant-scoped.service.js';

import { cardIsFull, giveBackOf, stampsEarned } from './loyalty-rules.js';

export interface ActiveProgram {
  readonly id: string;
  readonly name: string;
  readonly stampsNeeded: number;
  readonly itemIds: ReadonlySet<string>;
}

/** The company's stamp card while it is switched on; null otherwise. */
export async function activeProgram(tx: TenantClient): Promise<ActiveProgram | null> {
  const program = await tx.loyaltyProgram.findFirst({
    where: { active: true },
    include: { items: { select: { menuItemId: true } } },
  });
  if (!program) return null;
  return {
    id: program.id,
    name: program.name,
    stampsNeeded: program.stampsNeeded,
    itemIds: new Set(program.items.map((i) => i.menuItemId)),
  };
}

/** A customer's stamps on the card (0 before their first). */
export async function stampsOf(
  tx: TenantClient,
  programId: string,
  customerId: string,
): Promise<number> {
  const card = await tx.loyaltyCard.findUnique({
    where: { programId_customerId: { programId, customerId } },
    select: { stamps: true },
  });
  return card?.stamps ?? 0;
}

async function cardFor(
  tx: TenantClient,
  companyId: string,
  programId: string,
  customerId: string,
): Promise<string> {
  const card = await tx.loyaltyCard.upsert({
    where: { programId_customerId: { programId, customerId } },
    create: { id: generateId(), companyId, programId, customerId },
    update: {},
    select: { id: true },
  });
  return card.id;
}

/**
 * Use a full card on a new order. Takes off exactly the number needed, only
 * if the card still holds them (another till may have used them first).
 */
export async function useCard(
  tx: TenantClient,
  ctx: AuthContext,
  audit: AuditDispatcher,
  input: {
    readonly program: ActiveProgram;
    readonly customerId: string;
    readonly orderId: string;
    readonly item: string;
    readonly reward: string;
  },
): Promise<void> {
  const needed = input.program.stampsNeeded;
  const taken = await tx.loyaltyCard.updateMany({
    where: { programId: input.program.id, customerId: input.customerId, stamps: { gte: needed } },
    data: { stamps: { decrement: needed }, updatedAt: new Date() },
  });
  if (taken.count !== 1) throw fieldError({ redeem_line: ['too_few'] });
  const cardId = await cardFor(tx, ctx.companyId, input.program.id, input.customerId);
  await tx.loyaltyEntry.create({
    data: {
      id: generateId(),
      companyId: ctx.companyId,
      cardId,
      orderId: input.orderId,
      kind: 'redeem',
      stamps: -needed,
      createdBy: ctx.userId,
    },
  });
  await audit.record(tx, {
    companyId: ctx.companyId,
    userId: ctx.userId,
    action: 'LOYALTY_REWARD_GIVEN',
    entityType: 'restaurant_order',
    entityId: input.orderId,
    newValues: {
      customer_id: input.customerId,
      item: input.item,
      reward: input.reward,
      stamps_used: needed,
    },
  });
}

/**
 * Stamps for a paid order with a customer, once. Called when the order is
 * paid at the counter, and when later payments first cover it.
 */
export async function earnFor(
  tx: TenantClient,
  ctx: AuthContext,
  orderId: string,
): Promise<number> {
  const order = await tx.restaurantOrder.findFirst({
    where: { id: orderId },
    select: {
      customerId: true,
      paidAt: true,
      status: true,
      items: { where: { comboOf: null }, select: { menuItemId: true, quantity: true } },
      loyalty: { select: { kind: true } },
    },
  });
  if (!order?.customerId || order.paidAt === null || order.status === 'cancelled') return 0;
  if (order.loyalty.some((e) => e.kind === 'earn' || e.kind === 'cancel')) return 0;
  const program = await activeProgram(tx);
  if (!program) return 0;
  const freeUnits = order.loyalty.some((e) => e.kind === 'redeem') ? 1 : 0;
  const stamps = stampsEarned(
    order.items.map((l) => ({
      qualifies: l.menuItemId !== null && program.itemIds.has(l.menuItemId),
      quantity: l.quantity,
    })),
    freeUnits,
  );
  if (stamps <= 0) return 0;
  const cardId = await cardFor(tx, ctx.companyId, program.id, order.customerId);
  await tx.loyaltyCard.update({
    where: { id: cardId },
    data: { stamps: { increment: stamps }, updatedAt: new Date() },
  });
  await tx.loyaltyEntry.create({
    data: {
      id: generateId(),
      companyId: ctx.companyId,
      cardId,
      orderId,
      kind: 'earn',
      stamps,
      createdBy: ctx.userId,
    },
  });
  return stamps;
}

/** A cancelled order gives back what it earned and used; never below zero. */
export async function giveBack(
  tx: TenantClient,
  ctx: AuthContext,
  orderId: string,
): Promise<number> {
  const entries = await tx.loyaltyEntry.findMany({
    where: { orderId },
    select: { kind: true, stamps: true, cardId: true },
  });
  const first = entries[0];
  if (!first) return 0;
  const change = giveBackOf(entries);
  if (change === 0) return 0;
  await tx.$executeRaw`UPDATE "loyalty_cards" SET "stamps" = GREATEST(0, "stamps" + ${change}), "updated_at" = now() WHERE "id" = ${first.cardId}::uuid`;
  await tx.loyaltyEntry.create({
    data: {
      id: generateId(),
      companyId: ctx.companyId,
      cardId: first.cardId,
      orderId,
      kind: 'cancel',
      stamps: change,
      createdBy: ctx.userId,
    },
  });
  return change;
}

export { cardIsFull };
