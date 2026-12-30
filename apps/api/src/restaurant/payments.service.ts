/**
 * 1to1OS Business — Restaurants & Cafés, phase R3: payment methods, reasons,
 * cashier shifts, and taking and refunding money on an order.
 *
 *   - Money moves only through the caller's open shift at the order's
 *     branch (409 SHIFT_REQUIRED otherwise). One open shift per person.
 *   - A payment takes at most what is still due; a refund gives back at most
 *     what that method took on the order. Both lock the order first, so two
 *     cashiers cannot overshoot it together. Both are idempotent by the
 *     client's key: a repeated tap returns the order unchanged.
 *   - Closing a shift records what the drawer should hold (opening cash +
 *     cash payments − cash refunds) next to what was counted.
 *   - The owner manages the lists of payment methods and reasons. A company
 *     with no method gets "Cash" the first time the list is read.
 */

import { Inject, Injectable } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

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

import { RestaurantOrdersService } from './orders.service.js';
import type { OrderPayload } from './orders.service.js';
import {
  defaultCashMethod,
  expectedCash,
  itemsShare,
  netByMethod,
  paymentProblem,
  refundProblem,
  summarize,
} from './payment-rules.js';
import type { MoneyRow, PaymentKind, ReasonKind } from './payment-rules.js';
import {
  can,
  requireAction,
  requireOwner,
  resolveAccess,
  resolvePosAccess,
  resolveBranch,
} from './restaurant-access.js';
import type { RestaurantAccess } from './restaurant-access.js';
import type {
  CloseShiftDto,
  OpenShiftDto,
  PaymentDto,
  PaymentMethodDto,
  ReasonDto,
  RefundDto,
  RiderSettleDto,
  UpdatePaymentMethodDto,
  UpdateReasonDto,
} from './restaurant.dto.js';
import { issueOrderReceipt } from './order-receipts.js';
import { resolveReason } from './reasons.js';
import { money } from './restaurant-rules.js';
import { earnFor } from './loyalty.js';

export interface PaymentMethodPayload {
  readonly id: string;
  readonly name: string;
  readonly kind: PaymentKind;
  readonly active: boolean;
}

export interface ReasonPayload {
  readonly id: string;
  readonly kind: ReasonKind;
  readonly name: string;
  readonly active: boolean;
}

export interface ShiftPayload {
  readonly id: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
  readonly opened_at: string;
  readonly opening_cash: string;
  readonly closed_at: string | null;
  /** While open: what the drawer should hold now. At close: what it should have held. */
  readonly expected_cash: string;
  readonly counted_cash: string | null;
  /** Counted less expected; negative is a shortage. Null while open. */
  readonly difference: string | null;
  readonly close_note: string | null;
  readonly totals: {
    readonly payments: string;
    readonly refunds: string;
    readonly net: string;
    /** Orders, or till sales, that money moved on. */
    readonly orders: number;
    /** Cash put in (positive) or taken out (negative) of the drawer, with reasons. */
    readonly cash_moved: string;
    /** The cafe's tips, on top of payments; cash tips are in the drawer too. */
    readonly tips: string;
    readonly cash_tips: string;
  };
  readonly by_method: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly paid: string;
    readonly refunded: string;
    readonly net: string;
  }[];
}

/**
 * A shift is shared by both kinds of business: a restaurant's order
 * payments and a supermarket's till sales (with its cash in and out) all
 * land in the same drawer, so its totals read both.
 */
export const SHIFT_INCLUDE = {
  branch: { select: { id: true, name: true } },
  user: {
    select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
  },
  payments: {
    select: {
      orderId: true,
      methodId: true,
      methodKind: true,
      amount: true,
      tip: true,
      method: { select: { name: true } },
    },
  },
  storePayments: {
    select: {
      saleId: true,
      methodId: true,
      methodKind: true,
      amount: true,
      method: { select: { name: true } },
    },
  },
  cashMovements: { select: { amount: true } },
} as const satisfies Prisma.RestaurantShiftInclude;
export type ShiftRow = Prisma.RestaurantShiftGetPayload<{ include: typeof SHIFT_INCLUDE }>;

export function shiftPayload(row: ShiftRow): ShiftPayload {
  const taken = [
    ...row.payments.map((p) => ({ ...p, documentId: p.orderId })),
    ...row.storePayments.map((p) => ({ ...p, documentId: p.saleId })),
  ];
  const rows: MoneyRow[] = taken.map((p) => ({
    methodId: p.methodId,
    kind: p.methodKind,
    amount: money(p.amount),
  }));
  const opening = money(row.openingCash);
  // Cash put in or taken out of the drawer (with a reason) moves what it should hold.
  const moved = row.cashMovements.reduce((sum, m) => sum.add(money(m.amount)), money('0'));
  const tips = row.payments.reduce((sum, p) => sum.add(money(p.tip)), money('0'));
  const cashTips = row.payments
    .filter((p) => p.methodKind === 'cash')
    .reduce((sum, p) => sum.add(money(p.tip)), money('0'));
  const expected = row.expectedCash
    ? money(row.expectedCash)
    : expectedCash(opening, rows).add(moved).add(cashTips);
  const counted = row.countedCash ? money(row.countedCash) : null;
  const zero = money('0');
  const methods = new Map<
    string,
    { name: string; kind: PaymentKind; paid: Decimal; refunded: Decimal }
  >();
  let paid = zero;
  let refunded = zero;
  for (const p of taken) {
    const amount = money(p.amount);
    const entry = methods.get(p.methodId) ?? {
      name: p.method.name,
      kind: p.methodKind,
      paid: zero,
      refunded: zero,
    };
    if (amount.isPositive()) {
      entry.paid = entry.paid.add(amount);
      paid = paid.add(amount);
    } else {
      entry.refunded = entry.refunded.add(amount.negate());
      refunded = refunded.add(amount.negate());
    }
    methods.set(p.methodId, entry);
  }
  const user = row.user.employee
    ? `${row.user.employee.firstName} ${row.user.employee.lastName}`.trim()
    : row.user.email;
  return {
    id: row.id,
    branch: row.branch,
    user: { id: row.user.id, name: user },
    opened_at: row.openedAt.toISOString(),
    opening_cash: opening.toString(),
    closed_at: row.closedAt ? row.closedAt.toISOString() : null,
    expected_cash: expected.toString(),
    counted_cash: counted ? counted.toString() : null,
    difference: counted ? counted.subtract(expected).toString() : null,
    close_note: row.closeNote,
    totals: {
      payments: paid.toString(),
      refunds: refunded.toString(),
      net: paid.subtract(refunded).toString(),
      orders: new Set(taken.map((p) => p.documentId)).size,
      cash_moved: moved.toString(),
      tips: tips.toString(),
      cash_tips: cashTips.toString(),
    },
    by_method: [...methods.entries()].map(([id, m]) => ({
      method_id: id,
      name: m.name,
      kind: m.kind,
      paid: m.paid.toString(),
      refunded: m.refunded.toString(),
      net: m.paid.subtract(m.refunded).toString(),
    })),
  };
}

/**
 * Every company that takes money starts with "Cash", created the first time
 * its methods are read (restaurant and supermarket alike).
 */
export async function ensureCashMethod(tx: TenantClient, companyId: string): Promise<void> {
  if ((await tx.restaurantPaymentMethod.count()) > 0) return;
  const company = await tx.company.findUnique({
    where: { id: companyId },
    select: { defaultLocale: true },
  });
  // Two first readers at once: the second insert is skipped, not an error.
  await tx.restaurantPaymentMethod.createMany({
    data: [{ id: generateId(), companyId, ...defaultCashMethod(company?.defaultLocale ?? 'en') }],
    skipDuplicates: true,
  });
}

function shiftRequired(): AppException {
  return new AppException(ERROR_CODES.SHIFT_REQUIRED, 409);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class RestaurantPaymentsService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(RestaurantOrdersService) private readonly orders: RestaurantOrdersService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Payment methods
  // -------------------------------------------------------------------------

  /** The owner sees every method; staff who take money see the active ones. */
  methods(ctx: AuthContext): Promise<PaymentMethodPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolvePosAccess(tx, ctx);
      if (!access.owner) requireAction(access, 'payments.take');
      await this.ensureCash(tx, ctx);
      const rows = await tx.restaurantPaymentMethod.findMany({
        where: access.owner ? {} : { active: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, active: r.active }));
    });
  }

  async createMethod(
    ctx: AuthContext,
    dto: PaymentMethodDto,
    origin: RequestOrigin,
  ): Promise<PaymentMethodPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolvePosAccess(tx, ctx), true);
        await this.ensureCash(tx, ctx);
        const count = await tx.restaurantPaymentMethod.count();
        const id = generateId();
        await tx.restaurantPaymentMethod.create({
          data: { id, companyId: ctx.companyId, name: dto.name, kind: dto.kind, sortOrder: count },
        });
        await this.recordSetting(
          tx,
          ctx,
          origin,
          'RESTAURANT_PAYMENT_METHOD_CHANGED',
          'restaurant_payment_method',
          id,
          null,
          {
            name: dto.name,
            kind: dto.kind,
          },
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.methods(ctx);
  }

  async updateMethod(
    ctx: AuthContext,
    id: string,
    dto: UpdatePaymentMethodDto,
    origin: RequestOrigin,
  ): Promise<PaymentMethodPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolvePosAccess(tx, ctx), true);
        const before = await tx.restaurantPaymentMethod.findFirst({ where: { id } });
        if (!before) throw notFound();
        if (dto.active === false && before.active) {
          // Somebody has to be able to take money.
          const others = await tx.restaurantPaymentMethod.count({
            where: { active: true, id: { not: id } },
          });
          if (others === 0) throw fieldError({ active: ['invalid'] });
        }
        await tx.restaurantPaymentMethod.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });
        await this.recordSetting(
          tx,
          ctx,
          origin,
          'RESTAURANT_PAYMENT_METHOD_CHANGED',
          'restaurant_payment_method',
          id,
          { name: before.name, kind: before.kind, active: before.active },
          { name: dto.name, kind: dto.kind, active: dto.active },
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.methods(ctx);
  }

  private ensureCash(tx: TenantClient, ctx: AuthContext): Promise<void> {
    return ensureCashMethod(tx, ctx.companyId);
  }

  // -------------------------------------------------------------------------
  // Reasons
  // -------------------------------------------------------------------------

  reasons(ctx: AuthContext, kind: ReasonKind | undefined): Promise<ReasonPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolvePosAccess(tx, ctx);
      if (!access.owner && !can(access, 'orders.cancel') && !can(access, 'payments.refund'))
        requireAction(access, 'payments.refund');
      const rows = await tx.restaurantReason.findMany({
        where: { ...(kind ? { kind } : {}), ...(access.owner ? {} : { active: true }) },
        orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, active: r.active }));
    });
  }

  async createReason(
    ctx: AuthContext,
    dto: ReasonDto,
    origin: RequestOrigin,
  ): Promise<ReasonPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolvePosAccess(tx, ctx), true);
        const count = await tx.restaurantReason.count({ where: { kind: dto.kind } });
        const id = generateId();
        await tx.restaurantReason.create({
          data: { id, companyId: ctx.companyId, kind: dto.kind, name: dto.name, sortOrder: count },
        });
        await this.recordSetting(
          tx,
          ctx,
          origin,
          'RESTAURANT_REASON_CHANGED',
          'restaurant_reason',
          id,
          null,
          {
            kind: dto.kind,
            name: dto.name,
          },
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.reasons(ctx, undefined);
  }

  async updateReason(
    ctx: AuthContext,
    id: string,
    dto: UpdateReasonDto,
    origin: RequestOrigin,
  ): Promise<ReasonPayload[]> {
    try {
      await this.tenant(ctx, async (tx) => {
        requireOwner(await resolvePosAccess(tx, ctx), true);
        const before = await tx.restaurantReason.findFirst({ where: { id } });
        if (!before) throw notFound();
        await tx.restaurantReason.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });
        await this.recordSetting(
          tx,
          ctx,
          origin,
          'RESTAURANT_REASON_CHANGED',
          'restaurant_reason',
          id,
          { name: before.name, active: before.active },
          { name: dto.name, active: dto.active },
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ name: ['already_taken'] });
      throw error;
    }
    return this.reasons(ctx, undefined);
  }

  // -------------------------------------------------------------------------
  // Shifts
  // -------------------------------------------------------------------------

  /** The caller's open shift, wherever it is; null when they have none. */
  currentShift(ctx: AuthContext): Promise<ShiftPayload | null> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      this.requireMoney(access);
      const row = await tx.restaurantShift.findFirst({
        where: { userId: ctx.userId, closedAt: null },
        include: SHIFT_INCLUDE,
      });
      return row ? shiftPayload(row) : null;
    });
  }

  async openShift(
    ctx: AuthContext,
    dto: OpenShiftDto,
    origin: RequestOrigin,
  ): Promise<ShiftPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        this.requireMoney(access);
        const branchId = await resolveBranch(tx, access, dto.branch_id);
        const open = await tx.restaurantShift.findFirst({
          where: { userId: ctx.userId, closedAt: null },
          select: { id: true },
        });
        if (open) throw new AppException(ERROR_CODES.SHIFT_ALREADY_OPEN, 409);
        const id = generateId();
        await tx.restaurantShift.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            userId: ctx.userId,
            openingCash: dto.opening_cash,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_SHIFT_OPENED',
          entityType: 'restaurant_shift',
          entityId: id,
          newValues: { branch_id: branchId, opening_cash: dto.opening_cash },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return shiftPayload(
          await tx.restaurantShift.findUniqueOrThrow({ where: { id }, include: SHIFT_INCLUDE }),
        );
      });
    } catch (error) {
      // Two opens at once: the one-open-shift index refuses the second.
      if (isUniqueViolation(error)) throw new AppException(ERROR_CODES.SHIFT_ALREADY_OPEN, 409);
      throw error;
    }
  }

  /** The cashier closes their own shift; the owner may close anyone's (a forgotten drawer). */
  closeShift(
    ctx: AuthContext,
    id: string,
    dto: CloseShiftDto,
    origin: RequestOrigin,
  ): Promise<ShiftPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      this.requireMoney(access);
      await tx.$executeRaw`SELECT 1 FROM restaurant_shifts WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.restaurantShift.findFirst({
        where: { id, ...(access.owner ? {} : { userId: ctx.userId }) },
        include: SHIFT_INCLUDE,
      });
      if (!row) throw notFound();
      if (row.closedAt) throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
      const expected = shiftPayload(row).expected_cash;
      await tx.restaurantShift.update({
        where: { id },
        data: {
          closedAt: new Date(),
          closedBy: ctx.userId,
          expectedCash: expected,
          countedCash: dto.counted_cash,
          closeNote: dto.note?.trim() || null,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_SHIFT_CLOSED',
        entityType: 'restaurant_shift',
        entityId: id,
        newValues: { expected_cash: expected, counted_cash: dto.counted_cash },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return shiftPayload(
        await tx.restaurantShift.findUniqueOrThrow({ where: { id }, include: SHIFT_INCLUDE }),
      );
    });
  }

  /** The owner's view: recent shifts, newest first. */
  listShifts(ctx: AuthContext, branchId: string | undefined): Promise<ShiftPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const rows = await tx.restaurantShift.findMany({
        where: branchId ? { branchId } : {},
        orderBy: { openedAt: 'desc' },
        take: 60,
        include: SHIFT_INCLUDE,
      });
      return rows.map(shiftPayload);
    });
  }

  private requireMoney(access: RestaurantAccess): void {
    if (!access.owner) requireAction(access, 'shifts.use');
    else requireOwner(access);
  }

  // -------------------------------------------------------------------------
  // Payments and refunds
  // -------------------------------------------------------------------------

  async pay(
    ctx: AuthContext,
    orderId: string,
    dto: PaymentDto,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    try {
      await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireAction(access, 'payments.take');
        if (await this.repeated(tx, dto.client_key, orderId)) return;
        const { order, rows, shiftId } = await this.prepare(tx, ctx, access, orderId);
        const method = await tx.restaurantPaymentMethod.findFirst({
          // "On account" is the supermarket's customer credit; a restaurant order cannot use it.
          where: { id: dto.method_id, active: true, onAccount: false },
        });
        if (!method) throw fieldError({ method_id: ['not_found'] });
        const total = money(order.total);
        const amount = money(dto.amount);
        const before = summarize(total, rows);
        const problem = paymentProblem(amount, before.due);
        if (problem) throw fieldError({ amount: [problem] });
        if (dto.items) await this.checkItems(tx, orderId, dto.items, total, before.due, amount);
        const tip = money(dto.tip ?? '0');
        if (tip.isPositive()) {
          const settings = await tx.restaurantSettings.findUnique({
            where: { companyId: ctx.companyId },
            select: { tips: true },
          });
          if (!settings?.tips) throw fieldError({ tip: ['not_allowed'] });
        }
        const paymentId = generateId();
        await tx.restaurantOrderPayment.create({
          data: {
            id: paymentId,
            companyId: ctx.companyId,
            orderId,
            shiftId,
            methodId: method.id,
            methodKind: method.kind,
            type: 'payment',
            amount: amount.toString(),
            tip: tip.toString(),
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        if (dto.items) {
          await tx.restaurantPaymentItem.createMany({
            data: dto.items.map((i) => ({
              paymentId,
              itemId: i.item_id,
              companyId: ctx.companyId,
              quantity: i.quantity,
            })),
          });
        }
        const after = summarize(total, [
          ...rows,
          { methodId: method.id, kind: method.kind, amount },
        ]);
        if (!after.due.isPositive() && order.paidAt === null) {
          await tx.restaurantOrder.update({ where: { id: orderId }, data: { paidAt: new Date() } });
          // Phase 3: a paid order with a customer earns its stamps.
          await earnFor(tx, ctx, orderId);
          await issueOrderReceipt(tx, ctx.companyId, orderId, 'sale');
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_ORDER_PAID',
          entityType: 'restaurant_order',
          entityId: orderId,
          newValues: {
            method: method.name,
            amount: amount.toString(),
            due: after.due.toString(),
            shift_id: shiftId,
            ...(dto.items ? { items: dto.items.length } : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      });
    } catch (error) {
      // The same tap, sent twice at once: the second insert hits the key.
      if (!isUniqueViolation(error)) throw error;
    }
    return this.orders.get(ctx, orderId);
  }

  async refund(
    ctx: AuthContext,
    orderId: string,
    dto: RefundDto,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    try {
      await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireAction(access, 'payments.refund');
        if (await this.repeated(tx, dto.client_key, orderId)) return;
        const { order, rows, shiftId } = await this.prepare(tx, ctx, access, orderId, true);
        const method = await tx.restaurantPaymentMethod.findFirst({
          where: { id: dto.method_id },
        });
        if (!method) throw fieldError({ method_id: ['not_found'] });
        const amount = money(dto.amount);
        const paidWith = netByMethod(rows).get(method.id) ?? money('0');
        const problem = refundProblem(amount, paidWith);
        if (problem) throw fieldError({ amount: [problem] });
        const reason = await resolveReason(tx, 'refund', dto.reason_id, dto.note, 'note');
        await tx.restaurantOrderPayment.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            orderId,
            shiftId,
            methodId: method.id,
            methodKind: method.kind,
            type: 'refund',
            amount: amount.negate().toString(),
            reasonId: reason.id,
            reason: reason.text,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        // Everything given back: the tax authority hears of the return.
        const { net } = summarize(money(order.total), [
          ...rows,
          { methodId: method.id, kind: method.kind, amount: amount.negate() },
        ]);
        if (!net.isPositive() && order.paidAt !== null)
          await issueOrderReceipt(tx, ctx.companyId, orderId, 'return');
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_ORDER_REFUNDED',
          entityType: 'restaurant_order',
          entityId: orderId,
          newValues: {
            method: method.name,
            amount: amount.toString(),
            reason: reason.text,
            shift_id: shiftId,
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    return this.orders.get(ctx, orderId);
  }

  /** A payment by item: the items are still unpaid, and the amount is exactly their share. */
  private async checkItems(
    tx: TenantClient,
    orderId: string,
    picked: readonly { item_id: string; quantity: number }[],
    total: Decimal,
    due: Decimal,
    amount: Decimal,
  ): Promise<void> {
    if (new Set(picked.map((p) => p.item_id)).size !== picked.length)
      throw fieldError({ items: ['duplicate'] });
    const lines = await tx.restaurantOrderItem.findMany({
      where: { orderId, comboOf: null },
      select: {
        id: true,
        quantity: true,
        lineTotal: true,
        paidParts: { select: { quantity: true } },
      },
    });
    const share = itemsShare({
      lines: lines.map((l) => ({
        id: l.id,
        quantity: l.quantity,
        paidQuantity: l.paidParts.reduce((sum, p) => sum + p.quantity, 0),
        lineTotal: money(l.lineTotal),
      })),
      picked: picked.map((p) => ({ itemId: p.item_id, quantity: p.quantity })),
      total,
      due,
    });
    if (typeof share === 'string') throw fieldError({ items: [share] });
    // The bill changed since the till worked it out: show it again, take nothing.
    if (!share.equals(amount)) throw fieldError({ amount: ['not_equal'] });
  }

  /** A key already used: the same request again (no-op), or a reuse on another order (refused). */
  private async repeated(tx: TenantClient, clientKey: string, orderId: string): Promise<boolean> {
    const seen = await tx.restaurantOrderPayment.findFirst({
      where: { clientKey },
      select: { orderId: true },
    });
    if (!seen) return false;
    if (seen.orderId !== orderId) throw fieldError({ client_key: ['already_taken'] });
    return true;
  }

  /**
   * Lock the order, check the caller may touch it and has an open shift at
   * its branch, and read what has been paid so far.
   */
  private async prepare(
    tx: TenantClient,
    ctx: AuthContext,
    access: RestaurantAccess,
    orderId: string,
    refund = false,
  ): Promise<{
    order: { total: Prisma.Decimal; paidAt: Date | null; branchId: string };
    rows: MoneyRow[];
    shiftId: string;
  }> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.restaurantOrder.findFirst({
      where: { id: orderId, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
      select: {
        total: true,
        paidAt: true,
        branchId: true,
        status: true,
        payments: { select: { methodId: true, methodKind: true, amount: true } },
      },
    });
    if (!order) throw notFound();
    // A cancelled order takes no money (it only gives it back).
    if (order.status === 'cancelled' && !refund)
      throw new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
    const shift = await tx.restaurantShift.findFirst({
      where: { userId: ctx.userId, branchId: order.branchId, closedAt: null },
      select: { id: true },
    });
    if (!shift) throw shiftRequired();
    return {
      order,
      rows: order.payments.map((p) => ({
        methodId: p.methodId,
        kind: p.methodKind,
        amount: money(p.amount),
      })),
      shiftId: shift.id,
    };
  }

  private async recordSetting(
    tx: TenantClient,
    ctx: AuthContext,
    origin: RequestOrigin,
    action: 'RESTAURANT_PAYMENT_METHOD_CHANGED' | 'RESTAURANT_REASON_CHANGED',
    entityType: string,
    entityId: string,
    oldValues: Prisma.InputJsonObject | null,
    newValues: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action,
      entityType,
      entityId,
      ...(oldValues ? { oldValues } : {}),
      newValues,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    });
  }

  // -------------------------------------------------------------------------
  // Delivery: a rider hands in the cash at a till
  // -------------------------------------------------------------------------

  /** The delivered orders a rider still holds the money for, at the caller's till's branch. */
  private async riderRun(
    tx: TenantClient,
    ctx: AuthContext,
    riderId: string,
  ): Promise<{
    shiftId: string;
    branchId: string;
    rider: { id: string; name: string };
    orders: {
      id: string;
      number: number;
      due: Decimal;
      paidBy: 'cash' | 'card';
      rows: MoneyRow[];
      total: Decimal;
    }[];
  }> {
    const shift = await tx.restaurantShift.findFirst({
      where: { userId: ctx.userId, closedAt: null },
      select: { id: true, branchId: true },
    });
    if (!shift) throw shiftRequired();
    const rider = await tx.employee.findFirst({
      where: { id: riderId },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!rider) throw notFound();
    const rows = await tx.restaurantOrder.findMany({
      where: {
        branchId: shift.branchId,
        riderId,
        type: 'delivery',
        status: 'delivered',
        paidAt: null,
      },
      orderBy: { fulfilledAt: 'asc' },
      select: {
        id: true,
        number: true,
        total: true,
        paidBy: true,
        payments: { select: { methodId: true, methodKind: true, amount: true } },
      },
    });
    return {
      shiftId: shift.id,
      branchId: shift.branchId,
      rider: { id: rider.id, name: `${rider.firstName} ${rider.lastName}`.trim() },
      orders: rows.map((r) => {
        const paid = r.payments.map((p) => ({
          methodId: p.methodId,
          kind: p.methodKind,
          amount: money(p.amount),
        }));
        return {
          id: r.id,
          number: r.number,
          total: money(r.total),
          due: summarize(money(r.total), paid).due,
          paidBy: r.paidBy === 'card' ? 'card' : 'cash',
          rows: paid,
        };
      }),
    };
  }

  riderPreview(ctx: AuthContext, riderId: string): Promise<RiderCashPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'payments.take');
      return riderCashPayload(await this.riderRun(tx, ctx, riderId));
    });
  }

  /**
   * Each delivered order is paid into the caller's till, by the way the
   * rider was paid at the door; the cash counted against what was expected
   * is kept, and a difference needs a note.
   */
  async settleRider(
    ctx: AuthContext,
    dto: RiderSettleDto,
    origin: RequestOrigin,
  ): Promise<RiderCashPayload & { id: string; counted_cash: string; difference: string }> {
    const run = async (): Promise<
      RiderCashPayload & { id: string; counted_cash: string; difference: string }
    > =>
      this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireAction(access, 'payments.take');
        const seen = await tx.storeRiderSettlement.findFirst({
          where: { clientKey: dto.client_key },
        });
        if (seen) {
          const rider = await tx.employee.findUniqueOrThrow({
            where: { id: seen.riderId },
            select: { id: true, firstName: true, lastName: true },
          });
          const orders = await tx.restaurantOrder.findMany({
            where: { settlementId: seen.id },
            select: { id: true, number: true, total: true, paidBy: true },
          });
          return {
            id: seen.id,
            rider: { id: rider.id, name: `${rider.firstName} ${rider.lastName}`.trim() },
            orders: orders.map((o) => ({
              id: o.id,
              number: o.number,
              due: money(o.total).toString(),
              paid_by: o.paidBy === 'card' ? 'card' : 'cash',
            })),
            expected_cash: money(seen.expectedCash).toString(),
            card_total: money(seen.cardTotal).toString(),
            counted_cash: money(seen.countedCash).toString(),
            difference: money(seen.countedCash).subtract(money(seen.expectedCash)).toString(),
          };
        }
        const shiftRow = await tx.restaurantShift.findFirst({
          where: { userId: ctx.userId, closedAt: null },
          select: { branchId: true },
        });
        if (shiftRow)
          await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE branch_id = ${shiftRow.branchId}::uuid AND rider_id = ${dto.rider_id}::uuid AND status = 'delivered' AND paid_at IS NULL FOR UPDATE`;
        const runNow = await this.riderRun(tx, ctx, dto.rider_id);
        if (runNow.orders.length === 0) throw fieldError({ rider_id: ['empty'] });
        const preview = riderCashPayload(runNow);
        const counted = money(dto.counted_cash);
        const difference = counted.subtract(money(preview.expected_cash));
        if (!difference.isZero() && !dto.note?.trim()) throw fieldError({ note: ['required'] });
        const methods = await tx.restaurantPaymentMethod.findMany({
          where: { active: true, onAccount: false, kind: { in: ['cash', 'card'] } },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, kind: true },
        });
        const settlementId = generateId();
        await tx.storeRiderSettlement.create({
          data: {
            id: settlementId,
            companyId: ctx.companyId,
            branchId: runNow.branchId,
            riderId: dto.rider_id,
            shiftId: runNow.shiftId,
            orders: runNow.orders.length,
            expectedCash: preview.expected_cash,
            countedCash: counted.toString(),
            cardTotal: preview.card_total,
            note: dto.note?.trim() || null,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
          },
        });
        const now = new Date();
        for (const [index, order] of runNow.orders.entries()) {
          const method = methods.find((m) => m.kind === order.paidBy);
          if (!method) throw fieldError({ rider_id: ['not_allowed'] });
          if (order.due.isPositive()) {
            await tx.restaurantOrderPayment.create({
              data: {
                id: generateId(),
                companyId: ctx.companyId,
                orderId: order.id,
                shiftId: runNow.shiftId,
                methodId: method.id,
                methodKind: method.kind,
                type: 'payment',
                amount: order.due.toString(),
                tip: '0',
                clientKey: `${dto.client_key.slice(0, 56)}:r${String(index)}`,
                createdBy: ctx.userId,
              },
            });
          }
          await tx.restaurantOrder.update({
            where: { id: order.id },
            data: { paidAt: now, settlementId },
          });
          await earnFor(tx, ctx, order.id);
          await issueOrderReceipt(tx, ctx.companyId, order.id, 'sale');
        }
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'ONLINE_RIDER_SETTLED',
          entityType: 'store_rider_settlement',
          entityId: settlementId,
          newValues: {
            rider_id: dto.rider_id,
            orders: runNow.orders.length,
            expected_cash: preview.expected_cash,
            counted_cash: counted.toString(),
            difference: difference.toString(),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return {
          ...preview,
          id: settlementId,
          counted_cash: counted.toString(),
          difference: difference.toString(),
        };
      });
    try {
      return await run();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return run();
    }
  }
}

export interface RiderCashPayload {
  readonly rider: { readonly id: string; readonly name: string };
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly due: string;
    readonly paid_by: 'cash' | 'card';
  }[];
  readonly expected_cash: string;
  readonly card_total: string;
}

function riderCashPayload(run: {
  rider: { id: string; name: string };
  orders: readonly { id: string; number: number; due: Decimal; paidBy: 'cash' | 'card' }[];
}): RiderCashPayload {
  const sum = (kind: 'cash' | 'card'): string =>
    Decimal.sum(
      run.orders.filter((o) => o.paidBy === kind).map((o) => o.due),
      2,
    ).toString();
  return {
    rider: run.rider,
    orders: run.orders.map((o) => ({
      id: o.id,
      number: o.number,
      due: o.due.toString(),
      paid_by: o.paidBy,
    })),
    expected_cash: sum('cash'),
    card_total: sum('card'),
  };
}
