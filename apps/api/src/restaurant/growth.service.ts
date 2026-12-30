/**
 * 1to1OS Business — Restaurants & Cafés: what the owner sets up around the
 * order — delivery areas with their fee, the delivery apps whose orders are
 * typed in at the till, timed offers — and the branch's table bookings.
 *
 *   - Areas, apps and offers are the owner's; whoever takes orders reads them.
 *     Nothing is deleted: an archived one stays on the orders that used it.
 *   - An app has a payment method of its own, so its money never mixes with
 *     the drawer's cash and the sales report shows what each app still owes.
 *   - A table is never booked twice for the same time: the table's row is
 *     locked while its bookings are checked.
 */

import { Inject, Injectable } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { calendarDateIn, instantAt, parseCalendarDate } from '../attendance/zoned-time.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';

import type {
  DeliveryAppDto,
  OfferDto,
  ReservationDto,
  ReservationStatus,
  ZoneDto,
} from './growth.dto.js';
import { minutesOf } from './offer-rules.js';
import { requireAction, requireOwner, resolveAccess, resolveBranch } from './restaurant-access.js';
import type { RestaurantAccess } from './restaurant-access.js';
import { money } from './restaurant-rules.js';

export interface ZonePayload {
  readonly id: string;
  readonly branch_id: string;
  readonly name: string;
  readonly fee: string;
  readonly min_order: string;
}

export interface DeliveryAppPayload {
  readonly id: string;
  readonly name: string;
  /** Owner only. */
  readonly commission?: string;
}

export interface OfferPayload {
  readonly id: string;
  readonly name: string;
  readonly percent: string;
  readonly days: readonly number[];
  readonly start_time: string;
  readonly end_time: string;
  readonly category_ids: readonly string[];
  readonly item_ids: readonly string[];
  readonly active: boolean;
}

export interface ReservationPayload {
  readonly id: string;
  readonly branch_id: string;
  readonly table: { readonly id: string; readonly label: string } | null;
  readonly name: string;
  readonly phone: string;
  readonly guests: number;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly note: string | null;
  readonly status: ReservationStatus;
}

/** A booking that still holds its table. */
const HOLDING: readonly ReservationStatus[] = ['booked', 'seated'];

function unique(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

async function named<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (unique(error)) throw fieldError({ name: ['already_taken'] });
    throw error;
  }
}

@Injectable()
export class RestaurantGrowthService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Delivery areas
  // -------------------------------------------------------------------------

  zones(ctx: AuthContext, branchId: string | undefined): Promise<ZonePayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'orders.create');
      return this.zoneList(tx, await resolveBranch(tx, access, branchId));
    });
  }

  private async zoneList(tx: TenantClient, branchId: string): Promise<ZonePayload[]> {
    const rows = await tx.deliveryZone.findMany({
      where: { branchId, archivedAt: null },
      orderBy: { name: 'asc' },
    });
    return rows.map((z) => ({
      id: z.id,
      branch_id: z.branchId,
      name: z.name,
      fee: money(z.fee).toString(),
      min_order: money(z.minOrder).toString(),
    }));
  }

  /** Creates an area, or changes the one named by `id`. */
  saveZone(
    ctx: AuthContext,
    id: string | null,
    dto: ZoneDto,
    origin: RequestOrigin,
  ): Promise<ZonePayload[]> {
    return named(
      this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireOwner(access);
        const data = {
          name: dto.name,
          fee: money(dto.fee).toString(),
          minOrder: money(dto.min_order).toString(),
        };
        let branchId: string;
        let zoneId = id;
        if (zoneId) {
          const before = await tx.deliveryZone.findFirst({ where: { id: zoneId } });
          if (!before) throw notFound();
          branchId = before.branchId;
          await tx.deliveryZone.update({
            where: { id: zoneId },
            data: { ...data, ...(dto.archived ? { archivedAt: new Date() } : {}) },
          });
        } else {
          branchId = await resolveBranch(tx, access, dto.branch_id);
          zoneId = generateId();
          await tx.deliveryZone.create({
            data: { id: zoneId, companyId: ctx.companyId, branchId, ...data },
          });
        }
        await this.record(tx, ctx, origin, 'DELIVERY_SETUP_CHANGED', 'delivery_zone', zoneId, {
          ...data,
          ...(dto.archived ? { archived: true } : {}),
        });
        return this.zoneList(tx, branchId);
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Delivery apps
  // -------------------------------------------------------------------------

  apps(ctx: AuthContext): Promise<DeliveryAppPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'orders.create');
      return this.appList(tx, access);
    });
  }

  private async appList(tx: TenantClient, access: RestaurantAccess): Promise<DeliveryAppPayload[]> {
    const rows = await tx.deliveryApp.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
    });
    return rows.map((a) => ({
      id: a.id,
      name: a.name,
      ...(access.owner ? { commission: money(a.commission).toString() } : {}),
    }));
  }

  saveApp(
    ctx: AuthContext,
    id: string | null,
    dto: DeliveryAppDto,
    origin: RequestOrigin,
  ): Promise<DeliveryAppPayload[]> {
    return named(
      this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireOwner(access);
        const data = { name: dto.name, commission: money(dto.commission).toString() };
        let appId = id;
        if (appId) {
          const before = await tx.deliveryApp.findFirst({ where: { id: appId } });
          if (!before) throw notFound();
          await tx.deliveryApp.update({
            where: { id: appId },
            data: { ...data, ...(dto.archived ? { archivedAt: new Date() } : {}) },
          });
        } else {
          appId = generateId();
          await tx.deliveryApp.create({
            data: {
              id: appId,
              companyId: ctx.companyId,
              methodId: await this.appMethod(tx, ctx, dto.name),
              ...data,
            },
          });
        }
        await this.record(tx, ctx, origin, 'DELIVERY_SETUP_CHANGED', 'delivery_app', appId, {
          ...data,
          ...(dto.archived ? { archived: true } : {}),
        });
        return this.appList(tx, access);
      }),
    );
  }

  /** The app's own payment method: the one already named after it, or a new one. */
  private async appMethod(tx: TenantClient, ctx: AuthContext, name: string): Promise<string> {
    const found = await tx.restaurantPaymentMethod.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
    });
    if (found) {
      // Money that never enters the drawer cannot be counted as cash.
      if (found.kind === 'cash' || found.onAccount) throw fieldError({ name: ['already_taken'] });
      if (!found.active)
        await tx.restaurantPaymentMethod.update({
          where: { id: found.id },
          data: { active: true },
        });
      return found.id;
    }
    const id = generateId();
    await tx.restaurantPaymentMethod.create({
      data: {
        id,
        companyId: ctx.companyId,
        name,
        kind: 'other',
        sortOrder: await tx.restaurantPaymentMethod.count(),
      },
    });
    return id;
  }

  // -------------------------------------------------------------------------
  // Timed offers
  // -------------------------------------------------------------------------

  offers(ctx: AuthContext): Promise<OfferPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      return this.offerList(tx);
    });
  }

  private async offerList(tx: TenantClient): Promise<OfferPayload[]> {
    const rows = await tx.menuOffer.findMany({
      where: { archivedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      percent: money(o.percent).toString(),
      days: o.days,
      start_time: o.startTime,
      end_time: o.endTime,
      category_ids: o.categoryIds,
      item_ids: o.itemIds,
      active: o.active,
    }));
  }

  saveOffer(
    ctx: AuthContext,
    id: string | null,
    dto: OfferDto,
    origin: RequestOrigin,
  ): Promise<OfferPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const categoryIds = [...new Set(dto.category_ids)];
      const itemIds = [...new Set(dto.item_ids)];
      if (
        (await tx.menuCategory.count({ where: { id: { in: categoryIds } } })) !== categoryIds.length
      )
        throw fieldError({ category_ids: ['not_found'] });
      if ((await tx.menuItem.count({ where: { id: { in: itemIds } } })) !== itemIds.length)
        throw fieldError({ item_ids: ['not_found'] });
      const data = {
        name: dto.name,
        percent: money(dto.percent).toString(),
        days: [...new Set(dto.days)].sort((a, b) => a - b),
        startTime: dto.start_time,
        endTime: dto.end_time,
        categoryIds,
        itemIds,
        active: dto.active ?? true,
      };
      let offerId = id;
      if (offerId) {
        const before = await tx.menuOffer.findFirst({ where: { id: offerId } });
        if (!before) throw notFound();
        await tx.menuOffer.update({
          where: { id: offerId },
          data: { ...data, ...(dto.archived ? { archivedAt: new Date() } : {}) },
        });
      } else {
        offerId = generateId();
        await tx.menuOffer.create({ data: { id: offerId, companyId: ctx.companyId, ...data } });
      }
      await this.record(tx, ctx, origin, 'MENU_OFFER_CHANGED', 'menu_offer', offerId, {
        ...data,
        ...(dto.archived ? { archived: true } : {}),
      });
      return this.offerList(tx);
    });
  }

  // -------------------------------------------------------------------------
  // Bookings
  // -------------------------------------------------------------------------

  reservations(
    ctx: AuthContext,
    branchId: string | undefined,
    date: string | undefined,
  ): Promise<ReservationPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'tables.view');
      const branch = await resolveBranch(tx, access, branchId);
      const zone = await this.timeZone(tx, ctx);
      const day = date ? parseCalendarDate(date) : calendarDateIn(new Date(), zone);
      if (!day) throw fieldError({ date: ['invalid'] });
      const rows = await tx.restaurantReservation.findMany({
        where: {
          branchId: branch,
          startsAt: { gte: instantAt(day, 0, zone), lt: instantAt(day, 24 * 60, zone) },
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        include: { table: { select: { id: true, label: true } } },
      });
      return rows.map(reservationPayload);
    });
  }

  saveReservation(
    ctx: AuthContext,
    id: string | null,
    dto: ReservationDto,
    origin: RequestOrigin,
  ): Promise<ReservationPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'orders.create');
      const before = id ? await this.reservation(tx, access, id) : null;
      if (before && before.status !== 'booked') throw fieldError({ status: ['not_active'] });
      const branchId = before?.branchId ?? (await resolveBranch(tx, access, dto.branch_id));
      const zone = await this.timeZone(tx, ctx);
      const day = parseCalendarDate(dto.date);
      if (!day) throw fieldError({ date: ['invalid'] });
      const startsAt = instantAt(day, minutesOf(dto.time), zone);
      // A clock a few minutes off is not a mistake; yesterday is.
      if (startsAt.getTime() < Date.now() - 60 * 60_000) throw fieldError({ date: ['invalid'] });
      const endsAt = new Date(startsAt.getTime() + dto.minutes * 60_000);
      const tableId = dto.table_id ?? null;
      if (tableId) await this.freeTable(tx, branchId, tableId, startsAt, endsAt, id);
      const data = {
        tableId,
        name: dto.name,
        phone: dto.phone,
        guests: dto.guests,
        startsAt,
        endsAt,
        note: dto.note?.trim() || null,
      };
      const rowId = id ?? generateId();
      if (before) await tx.restaurantReservation.update({ where: { id: rowId }, data });
      else
        await tx.restaurantReservation.create({
          data: { id: rowId, companyId: ctx.companyId, branchId, createdBy: ctx.userId, ...data },
        });
      await this.record(
        tx,
        ctx,
        origin,
        'RESTAURANT_RESERVATION_CHANGED',
        'restaurant_reservation',
        rowId,
        {
          starts_at: startsAt.toISOString(),
          guests: dto.guests,
          table_id: tableId,
          ...(before ? {} : { created: true }),
        },
      );
      return this.loadReservation(tx, rowId);
    });
  }

  setReservationStatus(
    ctx: AuthContext,
    id: string,
    status: ReservationStatus,
    origin: RequestOrigin,
  ): Promise<ReservationPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'orders.create');
      const before = await this.reservation(tx, access, id);
      if (before.status === status) return this.loadReservation(tx, id);
      // Taking a cancelled booking back needs its table to be free still.
      if (!HOLDING.includes(before.status as ReservationStatus) && HOLDING.includes(status))
        if (before.tableId)
          await this.freeTable(
            tx,
            before.branchId,
            before.tableId,
            before.startsAt,
            before.endsAt,
            id,
          );
      await tx.restaurantReservation.update({ where: { id }, data: { status } });
      await this.record(
        tx,
        ctx,
        origin,
        'RESTAURANT_RESERVATION_CHANGED',
        'restaurant_reservation',
        id,
        { from: before.status, status },
      );
      return this.loadReservation(tx, id);
    });
  }

  private async reservation(
    tx: TenantClient,
    access: RestaurantAccess,
    id: string,
  ): Promise<{
    branchId: string;
    tableId: string | null;
    status: string;
    startsAt: Date;
    endsAt: Date;
  }> {
    const row = await tx.restaurantReservation.findFirst({ where: { id } });
    if (!row) throw notFound();
    // Another branch's booking does not exist for this person.
    if (!access.owner && !access.branchIds.includes(row.branchId)) throw notFound();
    return row;
  }

  private async loadReservation(tx: TenantClient, id: string): Promise<ReservationPayload> {
    return reservationPayload(
      await tx.restaurantReservation.findUniqueOrThrow({
        where: { id },
        include: { table: { select: { id: true, label: true } } },
      }),
    );
  }

  private async freeTable(
    tx: TenantClient,
    branchId: string,
    tableId: string,
    startsAt: Date,
    endsAt: Date,
    exceptId: string | null,
  ): Promise<void> {
    // Two people booking the same table at once wait for each other here.
    const table = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM restaurant_tables WHERE id = ${tableId}::uuid AND branch_id = ${branchId}::uuid AND archived_at IS NULL FOR UPDATE`,
    );
    if (table.length === 0) throw fieldError({ table_id: ['not_found'] });
    const clash = await tx.restaurantReservation.findFirst({
      where: {
        tableId,
        status: { in: [...HOLDING] },
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw fieldError({ table_id: ['already_taken'] });
  }

  private async timeZone(tx: TenantClient, ctx: AuthContext): Promise<string> {
    const company = await tx.company.findUniqueOrThrow({
      where: { id: ctx.companyId },
      select: { timezone: true },
    });
    return company.timezone;
  }

  private async record(
    tx: TenantClient,
    ctx: AuthContext,
    origin: RequestOrigin,
    action: 'DELIVERY_SETUP_CHANGED' | 'MENU_OFFER_CHANGED' | 'RESTAURANT_RESERVATION_CHANGED',
    entityType: string,
    entityId: string,
    newValues: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.audit.record(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      action,
      entityType,
      entityId,
      newValues,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    });
  }
}

function reservationPayload(row: {
  id: string;
  branchId: string;
  table: { id: string; label: string } | null;
  name: string;
  phone: string;
  guests: number;
  startsAt: Date;
  endsAt: Date;
  note: string | null;
  status: string;
}): ReservationPayload {
  return {
    id: row.id,
    branch_id: row.branchId,
    table: row.table,
    name: row.name,
    phone: row.phone,
    guests: row.guests,
    starts_at: row.startsAt.toISOString(),
    ends_at: row.endsAt.toISOString(),
    note: row.note,
    status: row.status as ReservationStatus,
  };
}
