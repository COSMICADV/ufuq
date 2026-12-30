/**
 * 1to1OS Business — restaurants and cafes: online ordering (cafe phase 4).
 *
 * A branch's order page (the same link a shop has) shows its menu, with sizes
 * and choices. The customer orders for delivery by the restaurant's riders
 * or for pickup, and pays cash or card at the door or the counter. The order
 * is an ordinary restaurant order — the kitchen and the pickup screen see it
 * at once — placed by the company's system actor, priced on the server.
 */
import { Inject, Injectable } from '@nestjs/common';
import { generateId, lookupOnlineShop, withPlatformContext } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';

import { SystemActorService } from '../attendance/system-actor.service.js';
import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { normalizePhone } from '../supermarket/customer-rules.js';
import { newShopSlug } from '../supermarket/online-rules.js';

import { resolveAccess, requireOwner } from './restaurant-access.js';

import { RestaurantOrdersService } from './orders.service.js';
import type { OrderPayload } from './orders.service.js';
import { money, RESTAURANT_ACTIVITY } from './restaurant-rules.js';
import type { OrderStatus } from './restaurant-rules.js';
import { choiceSellable } from './orders.service.js';
import { offerFor, offerPrice } from './offer-rules.js';
import { offersAt } from './offers.js';
import type { MenuOnlineSettingsDto, PlaceMenuOrderDto } from './restaurant.dto.js';

export interface MenuOnlineSettingsPayload {
  readonly branch: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly slug: string | null;
  readonly delivery: boolean;
  readonly pickup: boolean;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
}

export interface MenuPagePayload {
  readonly company: string;
  readonly branch: string;
  readonly currency: string;
  readonly delivery: boolean;
  readonly pickup: boolean;
  readonly delivery_fee: string;
  readonly min_order: string;
  readonly note: string | null;
  /** Areas with their own fee; empty: `delivery_fee` for every address. */
  readonly zones: readonly {
    readonly id: string;
    readonly name: string;
    readonly fee: string;
    readonly min_order: string;
  }[];
  readonly tax_rate: string;
  readonly prices_include_tax: boolean;
  readonly categories: readonly { readonly id: string; readonly name: string }[];
  readonly items: readonly {
    readonly id: string;
    readonly category_id: string;
    readonly name: string;
    readonly description: string | null;
    readonly price: string;
    /** An offer running now; the prices are already less it. */
    readonly offer: { readonly name: string; readonly percent: string } | null;
    readonly full_price: string;
    readonly sizes: readonly {
      readonly id: string;
      readonly name: string;
      readonly price: string;
      readonly full_price: string;
    }[];
    readonly options: readonly {
      readonly id: string;
      readonly kind: string;
      readonly name: string;
      readonly price: string;
    }[];
    readonly groups: readonly {
      readonly id: string;
      readonly name: string;
      readonly min_choices: number;
      readonly max_choices: number;
      readonly choices: readonly {
        readonly id: string;
        readonly name: string;
        readonly price: string;
      }[];
    }[];
  }[];
}

/** The road the customer sees: cooking, ready (to collect), on the way, done. */
export type MenuStep = 'received' | 'preparing' | 'ready' | 'on_the_way' | 'done' | 'cancelled';

export interface MenuTrackingPayload {
  readonly id: string;
  readonly number: number;
  readonly mode: 'delivery' | 'pickup';
  readonly step: MenuStep;
  readonly branch: string;
  readonly currency: string;
  readonly time_zone: string;
  readonly placed_at: string;
  readonly payment: 'cash' | 'card';
  readonly items: readonly {
    readonly name: string;
    readonly detail: string;
    readonly quantity: number;
    readonly line_total: string;
  }[];
  readonly subtotal: string;
  readonly tax: string;
  readonly prices_include_tax: boolean;
  readonly delivery_fee: string;
  readonly total: string;
}

const PLACE_PER_IP = 20;
const PLACE_PER_PHONE = 8;

function stepOf(status: OrderStatus, outAt: string | null): MenuStep {
  switch (status) {
    case 'new':
      return 'received';
    case 'preparing':
      return 'preparing';
    case 'ready':
      return outAt ? 'on_the_way' : 'ready';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'done';
  }
}

@Injectable()
export class RestaurantOnlineService extends TenantScopedService {
  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(RestaurantOrdersService) private readonly orders: RestaurantOrdersService,
    @Inject(SystemActorService) private readonly system: SystemActorService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Settings (owner)
  // -------------------------------------------------------------------------

  private async settingsPayloads(tx: TenantClient): Promise<MenuOnlineSettingsPayload[]> {
    const branches = await tx.restaurantBranch.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, online: true },
    });
    return branches.map((b) => ({
      branch: { id: b.id, name: b.name },
      enabled: b.online?.enabled ?? false,
      slug: b.online?.slug ?? null,
      delivery: b.online?.delivery ?? true,
      pickup: b.online?.pickup ?? true,
      delivery_fee: money(b.online?.deliveryFee ?? '0').toString(),
      min_order: money(b.online?.minOrder ?? '0').toString(),
      note: b.online?.note ?? null,
    }));
  }

  settings(ctx: AuthContext): Promise<MenuOnlineSettingsPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      return this.settingsPayloads(tx);
    });
  }

  saveSettings(
    ctx: AuthContext,
    branchId: string,
    dto: MenuOnlineSettingsDto,
    origin: RequestOrigin,
  ): Promise<MenuOnlineSettingsPayload[]> {
    return this.tenant(ctx, async (tx) => {
      requireOwner(await resolveAccess(tx, ctx));
      const branch = await tx.restaurantBranch.findFirst({
        where: { id: branchId, archivedAt: null },
        select: { id: true },
      });
      if (!branch) throw notFound();
      // An open page takes at least one kind of order.
      if (dto.enabled && !dto.delivery && !dto.pickup) throw fieldError({ pickup: ['required'] });
      const data = {
        enabled: dto.enabled,
        delivery: dto.delivery,
        pickup: dto.pickup,
        deliveryFee: money(dto.delivery_fee).toString(),
        minOrder: money(dto.min_order).toString(),
        note: dto.note?.trim() || null,
        updatedAt: new Date(),
      };
      const before = await tx.storeOnlineSettings.findUnique({ where: { branchId } });
      if (before) await tx.storeOnlineSettings.update({ where: { branchId }, data });
      else
        await tx.storeOnlineSettings.create({
          data: { branchId, companyId: ctx.companyId, slug: newShopSlug(), ...data },
        });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'ONLINE_SETTINGS_CHANGED',
        entityType: 'restaurant_branch',
        entityId: branchId,
        ...(before
          ? {
              oldValues: {
                enabled: before.enabled,
                delivery: before.delivery,
                pickup: before.pickup,
                delivery_fee: money(before.deliveryFee).toString(),
                min_order: money(before.minOrder).toString(),
              },
            }
          : {}),
        newValues: {
          enabled: data.enabled,
          delivery: data.delivery,
          pickup: data.pickup,
          delivery_fee: data.deliveryFee,
          min_order: data.minOrder,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      return this.settingsPayloads(tx);
    });
  }

  /** A restaurant's enabled page: its company, branch and settings. */
  private async onPage<T>(
    slug: string,
    fn: (tx: TenantClient, found: { companyId: string; branchId: string }) => Promise<T>,
  ): Promise<T> {
    const found = await withPlatformContext(this.prisma, (tx) => lookupOnlineShop(tx, slug));
    if (!found) throw notFound();
    return this.audit.withTenant(found.companyId, async (tx) => {
      const company = await tx.company.findUniqueOrThrow({
        where: { id: found.companyId },
        select: { businessActivity: true },
      });
      if (company.businessActivity !== RESTAURANT_ACTIVITY) throw notFound();
      return fn(tx, found);
    });
  }

  menu(slug: string): Promise<MenuPagePayload> {
    return this.onPage(slug, async (tx, found) => {
      const branch = await tx.restaurantBranch.findUniqueOrThrow({
        where: { id: found.branchId },
        select: { name: true, taxRate: true, online: true, company: true },
      });
      if (!branch.online?.enabled) throw notFound();
      const settings = await tx.restaurantSettings.findUnique({
        where: { companyId: found.companyId },
        select: { pricesIncludeTax: true },
      });
      const categories = await tx.menuCategory.findMany({
        where: { archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true },
      });
      const items = await tx.menuItem.findMany({
        where: { archivedAt: null, available: true, category: { archivedAt: null } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: {
          sizes: { orderBy: { sortOrder: 'asc' } },
          options: { orderBy: { sortOrder: 'asc' } },
          groups: {
            where: { group: { archivedAt: null } },
            orderBy: { sortOrder: 'asc' },
            include: {
              group: {
                include: {
                  choices: {
                    where: { archivedAt: null, available: true },
                    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                    include: { menuItem: { select: { available: true, archivedAt: true } } },
                  },
                },
              },
            },
          },
        },
      });
      const { running } = await offersAt(tx, found.companyId, new Date());
      const zones = await tx.deliveryZone.findMany({
        where: { branchId: found.branchId, archivedAt: null },
        orderBy: { name: 'asc' },
      });
      const used = new Set(items.map((i) => i.categoryId));
      return {
        company: branch.company.name,
        branch: branch.name,
        currency: branch.company.currency,
        delivery: branch.online.delivery,
        pickup: branch.online.pickup,
        delivery_fee: money(branch.online.deliveryFee).toString(),
        min_order: money(branch.online.minOrder).toString(),
        note: branch.online.note,
        zones: zones.map((z) => ({
          id: z.id,
          name: z.name,
          fee: money(z.fee).toString(),
          min_order: money(z.minOrder).toString(),
        })),
        tax_rate: money(branch.taxRate).toString(),
        prices_include_tax: settings?.pricesIncludeTax ?? false,
        categories: categories.filter((c) => used.has(c.id)),
        items: items.map((i) => {
          const offer = offerFor(running, i);
          const now = (price: { toString(): string }): string =>
            (offer ? offerPrice(money(price), offer.percent) : money(price)).toString();
          return {
            id: i.id,
            category_id: i.categoryId,
            name: i.name,
            description: i.description,
            price: now(i.price),
            offer: offer ? { name: offer.name, percent: offer.percent.toString() } : null,
            full_price: money(i.price).toString(),
            sizes: i.sizes.map((s) => ({
              id: s.id,
              name: s.name,
              price: now(s.price),
              full_price: money(s.price).toString(),
            })),
            options: i.options.map((o) => ({
              id: o.id,
              kind: o.kind,
              name: o.name,
              price: money(o.price).toString(),
            })),
            groups: i.groups.map((g) => ({
              id: g.group.id,
              name: g.group.name,
              min_choices: g.group.minChoices,
              max_choices: g.group.maxChoices,
              choices: g.group.choices.filter(choiceSellable).map((c) => ({
                id: c.id,
                name: c.name,
                price: money(c.price).toString(),
              })),
            })),
          };
        }),
      };
    });
  }

  async place(
    slug: string,
    dto: PlaceMenuOrderDto,
    origin: RequestOrigin,
  ): Promise<MenuTrackingPayload> {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw fieldError({ phone: ['invalid'] });
    for (const [key, max] of [
      [`online:menu:ip:${origin.ipAddress ?? 'unknown'}`, PLACE_PER_IP],
      [`online:menu:phone:${phone}`, PLACE_PER_PHONE],
    ] as const) {
      const limit = await this.limits.consume(key, max, 3600);
      if (!limit.allowed) throw new AppException(ERROR_CODES.RATE_LIMITED, 429);
    }
    // The page, the customer (the company's one list), and who places it.
    const prepared = await this.onPage(slug, async (tx, found) => {
      const settings = await tx.storeOnlineSettings.findUniqueOrThrow({
        where: { branchId: found.branchId },
      });
      if (dto.mode === 'delivery' && !settings.delivery)
        throw fieldError({ mode: ['not_allowed'] });
      if (dto.mode === 'pickup' && !settings.pickup) throw fieldError({ mode: ['not_allowed'] });
      const actor = await this.system.resolve(tx, found.companyId);
      let customer = await tx.storeCustomer.findFirst({ where: { phone }, select: { id: true } });
      if (!customer) {
        customer = await tx.storeCustomer.create({
          data: {
            id: generateId(),
            companyId: found.companyId,
            phone,
            name: dto.name.trim(),
            createdBy: actor,
          },
          select: { id: true },
        });
      }
      return {
        ...found,
        actor,
        customerId: customer.id,
        deliveryFee: money(settings.deliveryFee),
        minOrder: money(settings.minOrder),
      };
    });
    // The order itself goes through the restaurant's own order flow, as the company's system actor.
    const ctx: AuthContext = {
      sessionId: 'online-order',
      userId: prepared.actor,
      companyId: prepared.companyId,
      roleId: '',
      roleKey: 'admin',
      permissions: new Map(),
      clientType: 'web',
      callerEmployeeId: null,
    };
    const order: OrderPayload = await this.orders.create(
      ctx,
      {
        client_key: dto.client_key,
        branch_id: prepared.branchId,
        type: dto.mode === 'delivery' ? 'delivery' : 'takeaway',
        customer_name: dto.name.trim(),
        customer_phone: phone,
        ...(dto.mode === 'delivery'
          ? {
              delivery_address: dto.address?.trim() ?? '',
              ...(dto.zone_id ? { zone_id: dto.zone_id } : {}),
            }
          : {}),
        notes: dto.note?.trim() || null,
        items: dto.items,
        customer_id: prepared.customerId,
      },
      origin,
      { deliveryFee: prepared.deliveryFee, minOrder: prepared.minOrder, payOn: dto.payment },
    );
    return this.onPage(slug, (tx) => this.tracking(tx, order.id));
  }

  private async tracking(tx: TenantClient, id: string): Promise<MenuTrackingPayload> {
    const row = await tx.restaurantOrder.findUniqueOrThrow({
      where: { id },
      include: {
        branch: { select: { name: true } },
        items: { where: { comboOf: null }, orderBy: { sortOrder: 'asc' } },
        company: { select: { currency: true, timezone: true } },
      },
    });
    const settings = await tx.restaurantSettings.findUnique({
      where: { companyId: row.companyId },
      select: { pricesIncludeTax: true },
    });
    return {
      id: row.id,
      number: row.number,
      mode: row.type === 'delivery' ? 'delivery' : 'pickup',
      step: stepOf(row.status as OrderStatus, row.outAt ? row.outAt.toISOString() : null),
      branch: row.branch.name,
      currency: row.company.currency,
      time_zone: row.company.timezone,
      placed_at: row.createdAt.toISOString(),
      payment: row.payOn === 'card' ? 'card' : 'cash',
      items: row.items.map((l) => {
        const options = (Array.isArray(l.options) ? l.options : []) as { name?: string }[];
        return {
          name: l.name,
          detail: [l.sizeName, ...options.map((o) => o.name ?? '')].filter(Boolean).join(' · '),
          quantity: l.quantity,
          line_total: money(l.lineTotal).toString(),
        };
      }),
      subtotal: money(row.subtotal).subtract(money(row.discount)).toString(),
      tax: money(row.tax).toString(),
      prices_include_tax: settings?.pricesIncludeTax ?? false,
      delivery_fee: money(row.deliveryFee).toString(),
      total: money(row.total).toString(),
    };
  }

  /** The customer follows their order by its id (unguessable), on the branch's own page only. */
  track(slug: string, id: string): Promise<MenuTrackingPayload> {
    return this.onPage(slug, async (tx, found) => {
      const row = await tx.restaurantOrder.findFirst({
        where: { id, branchId: found.branchId, channel: 'online' },
        select: { id: true },
      });
      if (!row) throw notFound();
      return this.tracking(tx, row.id);
    });
  }
}
