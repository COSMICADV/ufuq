/**
 * Supermarket, phase 3: customers known by phone number, and their account.
 * The cafe, phase 3: one list per company — a restaurant or cafe finds and
 * adds the same customers at its till (without accounts on credit, which
 * stay the store's).
 *
 * Anyone at a till finds or adds a customer by phone. The owner sets a credit
 * limit (which makes the "On account" method), adjusts a balance with a
 * reason, and sees who owes what and for how long. A payment taken at the
 * till comes off the balance; cash goes into the drawer of the open till.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import type { Decimal } from '@ufuq/money';

import { instantAt } from '../attendance/zoned-time.js';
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

import { ensureAccountMethod, lockedBalance } from './commerce.js';
import { balanceOf, normalizePhone, oldestUnpaidDays } from './customer-rules.js';
import type {
  AdjustmentDto,
  CreateCustomerDto,
  CustomerPaymentDto,
  CustomersQueryDto,
  UpdateCustomerDto,
} from './customers.dto.js';
import { can } from '../restaurant/restaurant-access.js';
import { RESTAURANT_ACTIVITY } from '../restaurant/restaurant-rules.js';

import { allows, requireAction, resolveSupermarket } from './supermarket-access.js';
import type { SupermarketAccess } from './supermarket-access.js';
import { money } from './supermarket-rules.js';

export interface CustomerPayload {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly notes: string | null;
  readonly credit_limit: string;
  readonly balance: string;
  /** Room left on account (0 without a credit limit). */
  readonly available: string;
  readonly oldest_unpaid_days: number | null;
  readonly archived: boolean;
  readonly created_at: string;
}

export interface CustomerEntryPayload {
  readonly id: string;
  readonly kind: string;
  readonly amount: string;
  readonly sale: { readonly id: string; readonly number: number } | null;
  readonly method: string | null;
  readonly note: string | null;
  readonly at: string;
}

export interface CustomerDetail extends CustomerPayload {
  /** A restaurant or cafe: the customer's orders (empty for a store). */
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly type: string;
    readonly status: string;
    readonly total: string;
    readonly at: string;
  }[];
  readonly entries: readonly CustomerEntryPayload[];
  readonly sales: readonly {
    readonly id: string;
    readonly number: number;
    readonly kind: string;
    readonly status: string;
    readonly total: string;
    readonly at: string;
  }[];
}

export interface StatementPayload {
  readonly customer: CustomerPayload;
  readonly month: string;
  readonly opening: string;
  readonly closing: string;
  readonly entries: readonly CustomerEntryPayload[];
}

const ENTRY_INCLUDE = {
  sale: { select: { id: true, number: true } },
  method: { select: { name: true } },
} as const satisfies Prisma.StoreCustomerEntryInclude;
type EntryRow = Prisma.StoreCustomerEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

function entryPayload(e: EntryRow): CustomerEntryPayload {
  return {
    id: e.id,
    kind: e.kind,
    amount: money(e.amount).toString(),
    sale: e.sale,
    method: e.method?.name ?? null,
    // A payment's note holds only its client key.
    note: e.kind === 'payment' ? null : e.note,
    at: e.createdAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Who the caller is to the company's customer list: a store's or a restaurant's. */
interface CustomerAccess {
  readonly enabled: boolean;
  readonly owner: boolean;
  /** At a till, or seeing the branch's sales. */
  readonly canUse: boolean;
  /** A store (credit accounts, statements); false for a restaurant or cafe. */
  readonly store: boolean;
  readonly market: SupermarketAccess;
}

async function resolveCustomers(tx: TenantClient, ctx: AuthContext): Promise<CustomerAccess> {
  const market = await resolveSupermarket(tx, ctx);
  if (market.enabled)
    return {
      enabled: true,
      owner: market.owner,
      canUse: allows(market, 'sell') || allows(market, 'sales.view_branch'),
      store: true,
      market,
    };
  const base = market.base;
  if (base.enabled && base.activity === RESTAURANT_ACTIVITY)
    return {
      enabled: true,
      owner: base.owner,
      canUse: base.owner || can(base, 'orders.create') || can(base, 'payments.take'),
      store: false,
      market,
    };
  return { enabled: false, owner: false, canUse: false, store: false, market };
}

/** Customers are for anyone at a till, and for whoever sees the branch's sales. */
function requireCustomers(access: CustomerAccess): void {
  if (!access.enabled) throw notFound();
  if (!access.canUse) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}

/** Accounts on credit are the store's: elsewhere they do not exist. */
function requireStore(access: CustomerAccess): void {
  requireCustomers(access);
  if (!access.store) throw notFound();
}

function requireOwner(access: CustomerAccess): void {
  if (!access.store) throw notFound();
  if (!access.owner) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
}

@Injectable()
export class CustomersService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  private async payloads(
    tx: TenantClient,
    rows: readonly {
      id: string;
      phone: string;
      name: string;
      notes: string | null;
      creditLimit: { toString(): string };
      archivedAt: Date | null;
      createdAt: Date;
    }[],
  ): Promise<CustomerPayload[]> {
    const entries = await tx.storeCustomerEntry.findMany({
      where: { customerId: { in: rows.map((r) => r.id) } },
      select: { customerId: true, amount: true, createdAt: true },
    });
    const by = new Map<string, { amount: Decimal; createdAt: Date }[]>();
    for (const e of entries) {
      const list = by.get(e.customerId) ?? [];
      list.push({ amount: money(e.amount), createdAt: e.createdAt });
      by.set(e.customerId, list);
    }
    const now = new Date();
    return rows.map((r) => {
      const mine = by.get(r.id) ?? [];
      const balance = balanceOf(mine);
      const limit = money(r.creditLimit);
      const room = limit.subtract(balance);
      return {
        id: r.id,
        phone: r.phone,
        name: r.name,
        notes: r.notes,
        credit_limit: limit.toString(),
        balance: balance.toString(),
        available: (limit.isPositive() && room.isPositive() ? room : money('0')).toString(),
        oldest_unpaid_days: balance.isPositive() ? oldestUnpaidDays(mine, now) : null,
        archived: r.archivedAt !== null,
        created_at: r.createdAt.toISOString(),
      };
    });
  }

  private async one(tx: TenantClient, id: string): Promise<CustomerPayload> {
    const row = await tx.storeCustomer.findFirst({ where: { id } });
    if (!row) throw notFound();
    const [payload] = await this.payloads(tx, [row]);
    if (!payload) throw notFound();
    return payload;
  }

  list(ctx: AuthContext, query: CustomersQueryDto): Promise<CustomerPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireCustomers(await resolveCustomers(tx, ctx));
      const text = query.q?.trim() ?? '';
      const phone = text ? normalizePhone(text) : null;
      const digits = text.replace(/\D/g, '');
      const rows = await tx.storeCustomer.findMany({
        where: {
          ...(query.archived === 'true' ? {} : { archivedAt: null }),
          ...(text
            ? {
                OR: [
                  { name: { contains: text, mode: 'insensitive' } },
                  ...(digits.length >= 3 ? [{ phone: { contains: phone ?? digits } }] : []),
                ],
              }
            : {}),
        },
        orderBy: { name: 'asc' },
        take: 200,
      });
      const out = await this.payloads(tx, rows);
      return query.owing === 'true' ? out.filter((c) => money(c.balance).isPositive()) : out;
    });
  }

  /** The till's lookup: one customer by phone, or 404. */
  byPhone(ctx: AuthContext, phone: string): Promise<CustomerPayload> {
    return this.tenant(ctx, async (tx) => {
      requireCustomers(await resolveCustomers(tx, ctx));
      const normal = normalizePhone(phone);
      if (!normal) throw fieldError({ phone: ['invalid'] });
      const row = await tx.storeCustomer.findFirst({ where: { phone: normal, archivedAt: null } });
      if (!row) throw notFound();
      return this.one(tx, row.id);
    });
  }

  async create(
    ctx: AuthContext,
    dto: CreateCustomerDto,
    origin: RequestOrigin,
  ): Promise<CustomerPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveCustomers(tx, ctx);
        requireCustomers(access);
        const phone = normalizePhone(dto.phone);
        if (!phone) throw fieldError({ phone: ['invalid'] });
        // A credit limit is the owner's to give, and only a store's.
        if (dto.credit_limit && money(dto.credit_limit).isPositive()) {
          if (!access.store) throw fieldError({ credit_limit: ['not_allowed'] });
          if (!access.owner) throw new AppException(ERROR_CODES.FORBIDDEN, 403);
        }
        const id = generateId();
        await tx.storeCustomer.create({
          data: {
            id,
            companyId: ctx.companyId,
            phone,
            name: dto.name.trim(),
            notes: dto.notes?.trim() || null,
            creditLimit: dto.credit_limit ? money(dto.credit_limit).toString() : '0',
            createdBy: ctx.userId,
          },
        });
        if (dto.credit_limit && money(dto.credit_limit).isPositive())
          await ensureAccountMethod(tx, ctx.companyId);
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'STORE_CUSTOMER_CREATED',
          entityType: 'store_customer',
          entityId: id,
          newValues: { phone, name: dto.name.trim(), credit_limit: dto.credit_limit ?? '0' },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.one(tx, id);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ phone: ['already_taken'] });
      throw error;
    }
  }

  async update(
    ctx: AuthContext,
    id: string,
    dto: UpdateCustomerDto,
    origin: RequestOrigin,
  ): Promise<CustomerPayload> {
    try {
      return await this.tenant(ctx, async (tx) => {
        const access = await resolveCustomers(tx, ctx);
        requireCustomers(access);
        const before = await tx.storeCustomer.findFirst({ where: { id } });
        if (!before) throw notFound();
        if ((dto.credit_limit !== undefined || dto.archived !== undefined) && !access.owner)
          throw new AppException(ERROR_CODES.FORBIDDEN, 403);
        if (dto.credit_limit !== undefined && !access.store)
          throw fieldError({ credit_limit: ['not_allowed'] });
        const phone = dto.phone === undefined ? undefined : normalizePhone(dto.phone);
        if (phone === null) throw fieldError({ phone: ['invalid'] });
        await tx.storeCustomer.update({
          where: { id },
          data: {
            ...(phone ? { phone } : {}),
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
            ...(dto.credit_limit !== undefined
              ? { creditLimit: money(dto.credit_limit).toString() }
              : {}),
            ...(dto.archived !== undefined ? { archivedAt: dto.archived ? new Date() : null } : {}),
            updatedAt: new Date(),
          },
        });
        if (dto.credit_limit !== undefined && money(dto.credit_limit).isPositive())
          await ensureAccountMethod(tx, ctx.companyId);
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'STORE_CUSTOMER_UPDATED',
          entityType: 'store_customer',
          entityId: id,
          oldValues: {
            phone: before.phone,
            name: before.name,
            credit_limit: money(before.creditLimit).toString(),
          },
          newValues: {
            ...(phone ? { phone } : {}),
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.credit_limit !== undefined ? { credit_limit: dto.credit_limit } : {}),
            ...(dto.archived !== undefined ? { archived: dto.archived } : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        return this.one(tx, id);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw fieldError({ phone: ['already_taken'] });
      throw error;
    }
  }

  detail(ctx: AuthContext, id: string): Promise<CustomerDetail> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveCustomers(tx, ctx);
      requireCustomers(access);
      const customer = await this.one(tx, id);
      const entries = await tx.storeCustomerEntry.findMany({
        where: { customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: ENTRY_INCLUDE,
      });
      const sales = await tx.storeSale.findMany({
        where: { customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, number: true, kind: true, status: true, total: true, createdAt: true },
      });
      // A restaurant or cafe: the customer's orders.
      const orders = access.store
        ? []
        : await tx.restaurantOrder.findMany({
            where: { customerId: id },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: {
              id: true,
              number: true,
              type: true,
              status: true,
              total: true,
              createdAt: true,
            },
          });
      return {
        ...customer,
        orders: orders.map((o) => ({
          id: o.id,
          number: o.number,
          type: o.type,
          status: o.status,
          total: money(o.total).toString(),
          at: o.createdAt.toISOString(),
        })),
        entries: entries.map(entryPayload),
        sales: sales.map((s) => ({
          id: s.id,
          number: s.number,
          kind: s.kind,
          status: s.status,
          total: money(s.total).toString(),
          at: s.createdAt.toISOString(),
        })),
      };
    });
  }

  /** A month of the account: the balance it opened and closed with, and what moved it. */
  statement(ctx: AuthContext, id: string, month: string): Promise<StatementPayload> {
    return this.tenant(ctx, async (tx) => {
      requireStore(await resolveCustomers(tx, ctx));
      const customer = await this.one(tx, id);
      const company = await tx.company.findUniqueOrThrow({
        where: { id: ctx.companyId },
        select: { timezone: true },
      });
      const [y, m] = month.split('-').map(Number) as [number, number];
      const from = instantAt({ year: y, month: m, day: 1 }, 0, company.timezone);
      const next = m === 12 ? { year: y + 1, month: 1, day: 1 } : { year: y, month: m + 1, day: 1 };
      const to = instantAt(next, 0, company.timezone);
      const before = await tx.storeCustomerEntry.findMany({
        where: { customerId: id, createdAt: { lt: from } },
        select: { amount: true },
      });
      const during = await tx.storeCustomerEntry.findMany({
        where: { customerId: id, createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'asc' },
        include: ENTRY_INCLUDE,
      });
      const opening = balanceOf(before);
      return {
        customer,
        month,
        opening: opening.toString(),
        closing: opening.add(balanceOf(during)).toString(),
        entries: during.map(entryPayload),
      };
    });
  }

  /** A payment towards the balance, taken at the caller's open till. */
  async pay(
    ctx: AuthContext,
    id: string,
    dto: CustomerPaymentDto,
    origin: RequestOrigin,
  ): Promise<CustomerDetail> {
    await this.tenant(ctx, async (tx) => {
      const access = await resolveCustomers(tx, ctx);
      requireStore(access);
      requireAction(access.market, 'sell');
      const seen = await tx.storeCustomerEntry.findFirst({
        where: { customerId: id, kind: 'payment', note: { startsWith: `#${dto.client_key}` } },
        select: { id: true },
      });
      if (seen) return;
      const shift = await tx.restaurantShift.findFirst({
        where: { userId: ctx.userId, closedAt: null },
        select: { id: true },
      });
      if (!shift) throw new AppException(ERROR_CODES.SHIFT_REQUIRED, 409);
      const account = await lockedBalance(tx, id);
      if (!account) throw notFound();
      const amount = money(dto.amount);
      if (!amount.isPositive()) throw fieldError({ amount: ['invalid'] });
      if (amount.compare(account.balance) > 0) throw fieldError({ amount: ['too_large'] });
      const method = await tx.restaurantPaymentMethod.findFirst({
        where: { id: dto.method_id, active: true, onAccount: false },
        select: { id: true, kind: true, name: true },
      });
      if (!method) throw fieldError({ method_id: ['not_found'] });
      await tx.storeCustomerEntry.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          customerId: id,
          kind: 'payment',
          amount: amount.negate().toString(),
          methodId: method.id,
          shiftId: shift.id,
          // The client key keeps a repeated tap from paying twice.
          note: `#${dto.client_key}`,
          createdBy: ctx.userId,
        },
      });
      // Cash paid in goes into the drawer, so the till still balances.
      if (method.kind === 'cash') {
        await tx.posCashMovement.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            shiftId: shift.id,
            amount: amount.toString(),
            reason: `Account payment: ${account.name}`.slice(0, 300),
            createdBy: ctx.userId,
          },
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_CUSTOMER_PAYMENT',
        entityType: 'store_customer',
        entityId: id,
        newValues: {
          amount: amount.toString(),
          method: method.name,
          balance: account.balance.subtract(amount).toString(),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
    });
    return this.detail(ctx, id);
  }

  /** The owner corrects a balance, with a reason (positive adds to what is owed). */
  async adjust(
    ctx: AuthContext,
    id: string,
    dto: AdjustmentDto,
    origin: RequestOrigin,
  ): Promise<CustomerDetail> {
    await this.tenant(ctx, async (tx) => {
      requireOwner(await resolveCustomers(tx, ctx));
      const account = await lockedBalance(tx, id);
      if (!account) throw notFound();
      const amount = money(dto.amount);
      if (amount.isZero()) throw fieldError({ amount: ['invalid'] });
      await tx.storeCustomerEntry.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          customerId: id,
          kind: 'adjustment',
          amount: amount.toString(),
          note: dto.note.trim(),
          createdBy: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'STORE_CUSTOMER_ADJUSTED',
        entityType: 'store_customer',
        entityId: id,
        newValues: { amount: amount.toString(), note: dto.note.trim() },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
    });
    return this.detail(ctx, id);
  }
}
