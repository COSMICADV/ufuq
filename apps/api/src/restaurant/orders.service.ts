/**
 * 1to1OS Business — Restaurants & Cafés: orders, from the POS through the
 * kitchen to the waiter, the pickup counter or delivery.
 *
 *   - Confirming an order prices it on the server from the menu as it is now
 *     (the screen's prices are never trusted), numbers it per branch, and
 *     tells every screen of that branch at once (restaurant-events.ts).
 *   - A repeated "Confirm" (double tap, retry after a dropped connection)
 *     carries the same client_key and gets the first order back.
 *   - Status changes lock the order row, so two screens tapping at once
 *     cannot both move it; every change is kept in the order's own history
 *     and in the audit log.
 *   - Kitchen staff receive orders without any prices or totals.
 *   - Phase R2: confirming an order costs every line from its recipe and,
 *     when the branch draws from a warehouse, takes the ingredients out of
 *     it through the stock ledger ('sale' movements referencing the order),
 *     at the location's average cost, in the same transaction. The
 *     company's negative-stock setting decides whether a short ingredient
 *     refuses the order (422 STOCK_INSUFFICIENT) or lets it through.
 *     Cancelling an order the kitchen has not started returns them
 *     ('return' movements at the same cost); after that, the food was made.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { generateId, Prisma } from '@ufuq/db';
import type { PrismaClient, TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import type { Redis } from 'ioredis';

import { AuditDispatcher } from '../auth/audit-dispatcher.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppException } from '../common/app-exception.js';
import { PRISMA_CLIENT } from '../common/db.tokens.js';
import { ERROR_CODES } from '../common/errors.js';
import { REDIS_CLIENT } from '../common/redis.tokens.js';
import type { RequestOrigin } from '../common/request-context.js';
import {
  fieldError,
  notFound,
  TenantScopedService,
} from '../company-structure/tenant-scoped.service.js';
import { calendarDateIn, instantAt } from '../attendance/zoned-time.js';
import { StockLedgerService } from '../warehouse/stock-ledger.service.js';
import type { LedgerEntry } from '../warehouse/stock-ledger.service.js';
import { quantity as toQuantity } from '../warehouse/warehouse-rules.js';

import { checkApproval } from './approvals.js';
import { issueOrderReceipt } from './order-receipts.js';
import { can, requireAction, resolveAccess, resolveBranch } from './restaurant-access.js';
import type { RestaurantAccess } from './restaurant-access.js';
import { RestaurantEvents } from './restaurant-events.js';
import type { OrderEvent } from './restaurant-events.js';
import type { CreateOrderDto, OrdersQueryDto, OrderView } from './restaurant.dto.js';
import { productCosts, recipesOf } from './recipe-costs.js';
import { summarize } from './payment-rules.js';
import type { PaymentStatus } from './payment-rules.js';
import { resolveReason } from './reasons.js';
import { recipeCost } from './recipe-rules.js';
import { checkChoices, statusAfterMade, totalUse, unitRecipe } from './cafe-rules.js';
import { offerFor, offerPrice } from './offer-rules.js';
import { offersAt } from './offers.js';
import { choiceRecipesOf } from './cafe-stock.js';
import { activeProgram, earnFor, giveBack, stampsOf, useCard } from './loyalty.js';
import { rewardProblem } from './loyalty-rules.js';
import {
  ACTIVE_STATUSES,
  cancellable,
  discountNeedsApproval,
  mergedStatus,
  money,
  MONEY_SCALE,
  orderTotals,
  percentOf,
  priceLine,
  transitionAction,
} from './restaurant-rules.js';
import type { OrderStatus, OrderType } from './restaurant-rules.js';

export interface OrderOptionLine {
  /** 'choice': from one of the item's choice groups (the cafe), with its group's name. */
  readonly kind: 'extra' | 'customization' | 'choice';
  readonly name: string;
  readonly group?: string;
  /** A combo's dish, which also has a line of its own to make. */
  readonly dish?: true;
  /** Absent for kitchen staff. */
  readonly price?: string;
}

export interface OrderLinePayload {
  readonly id: string;
  readonly menu_item_id: string | null;
  readonly name: string;
  readonly size_name: string | null;
  readonly quantity: number;
  readonly options: readonly OrderOptionLine[];
  readonly notes: string | null;
  readonly image_version: number | null;
  /** The menu category the item sits in now; null when the item was removed. */
  readonly category: {
    readonly id: string;
    readonly name: string;
    readonly sort_order: number;
  } | null;
  /** A combo's part: the line that sold it. Something to make, never to pay for. */
  readonly combo_of: string | null;
  readonly unit_price?: string;
  readonly line_total?: string;
  /** Sold under a timed offer: its name, and one unit's price without it. */
  readonly offer?: string;
  readonly full_price?: string;
  /** Cafe: the station that makes it (null: any), and when it was made there. */
  readonly station: { readonly id: string; readonly name: string } | null;
  readonly made_at: string | null;
  /** How the kitchen makes it, from the menu; null when the owner wrote nothing. */
  readonly prep: string | null;
  /** How many of them payments already covered, when the bill is split by item. */
  readonly paid_quantity?: number;
}

export interface OrderPayload {
  readonly id: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly number: number;
  readonly type: OrderType;
  readonly status: OrderStatus;
  readonly table: { readonly id: string; readonly label: string } | null;
  readonly waiter: { readonly id: string; readonly name: string } | null;
  readonly customer_name: string | null;
  readonly customer_phone: string | null;
  /** Cafe, phase 3: the customer from the company's list, if one was named. */
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string } | null;
  readonly delivery_address: string | null;
  /** 'online' for an order from the branch's order page. */
  readonly channel: 'pos' | 'online' | 'app';
  readonly zone: { readonly id: string; readonly name: string } | null;
  /** The delivery app it came from, and the app's own order number. */
  readonly app: {
    readonly id: string;
    readonly name: string;
    readonly reference: string | null;
  } | null;
  /** How an online customer said they would pay; null otherwise. */
  readonly pay_on: 'cash' | 'card' | null;
  /** The delivery screen: the rider, when they left, and how they were paid at the door. */
  readonly rider: { readonly id: string; readonly name: string } | null;
  readonly out_at: string | null;
  readonly paid_by: 'cash' | 'card' | null;
  readonly notes: string | null;
  readonly items: readonly OrderLinePayload[];
  readonly created_by: string;
  readonly created_at: string;
  readonly preparing_at: string | null;
  readonly ready_at: string | null;
  readonly fulfilled_at: string | null;
  readonly cancelled_at: string | null;
  readonly cancel_reason: string | null;
  /** Closed because its lines joined this order's bill. */
  readonly merged_into: { readonly id: string; readonly number: number } | null;
  /** The sale's e-receipt, once one was issued; absent for kitchen staff. */
  readonly e_receipt?: { readonly uuid: string; readonly status: string } | null;
  /** Absent for kitchen staff. */
  readonly totals?: {
    readonly subtotal: string;
    /** Every discount, the stamp card's free item included. */
    readonly discount: string;
    /** Why a discount was typed at the till. */
    readonly discount_reason: string | null;
    /** The part of the discount that is the stamp card's free item. */
    readonly reward: string;
    /** An online delivery's fee, inside the total. */
    readonly delivery_fee: string;
    /** Owner only: what the delivery app keeps. */
    readonly app_commission?: string;
    readonly service: string;
    readonly tax: string;
    readonly total: string;
    readonly tax_rate: string;
    readonly service_rate: string;
    /** Phase R2, owner only: ingredient cost when sold; null when no line had a recipe. */
    readonly cost?: string | null;
  };
  /** Phase R3; absent for kitchen staff. */
  readonly payment?: {
    readonly status: PaymentStatus;
    readonly paid: string;
    readonly refunded: string;
    readonly due: string;
    readonly lines: readonly {
      readonly id: string;
      readonly type: 'payment' | 'refund';
      readonly method_id: string;
      readonly method: string;
      readonly kind: 'cash' | 'card' | 'other';
      /** Negative for a refund. */
      readonly amount: string;
      /** Given on top of the payment (the cafe's tips). */
      readonly tip: string;
      readonly reason: string | null;
      readonly at: string;
    }[];
  };
  readonly history?: readonly {
    readonly from: OrderStatus | null;
    readonly to: OrderStatus;
    readonly at: string;
    readonly by: string;
    readonly note: string | null;
  }[];
}

const ORDER_INCLUDE = {
  branch: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true, phone: true } },
  rider: { select: { id: true, firstName: true, lastName: true } },
  table: { select: { id: true, label: true } },
  zone: { select: { id: true, name: true } },
  app: { select: { id: true, name: true } },
  waiter: { select: { id: true, firstName: true, lastName: true } },
  mergedInto: { select: { id: true, number: true } },
  etaReceipts: { where: { receiptType: 's' }, select: { uuid: true, status: true }, take: 1 },
  items: {
    orderBy: { sortOrder: 'asc' },
    include: {
      paidParts: { select: { quantity: true } },
      station: { select: { id: true, name: true } },
      menuItem: {
        select: {
          imageKey: true,
          imageVersion: true,
          prepInstructions: true,
          category: { select: { id: true, name: true, sortOrder: true } },
        },
      },
    },
  },
  payments: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      type: true,
      amount: true,
      methodId: true,
      methodKind: true,
      reason: true,
      tip: true,
      createdAt: true,
      method: { select: { name: true } },
    },
  },
} as const satisfies Prisma.RestaurantOrderInclude;

type OrderRow = Prisma.RestaurantOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

interface StoredOption {
  readonly kind: 'extra' | 'customization' | 'choice';
  readonly name: string;
  readonly price: string;
  /** Choices: the group it came from, and the choice itself (its recipe follows it). */
  readonly group?: string;
  readonly choice_id?: string;
  /** A dish of its own: it has a line beside this one (combo_of). */
  readonly dish?: true;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** A combo's parts right after the line that sold them. */
function withParts<T extends { id: string; comboOf: string | null }>(lines: readonly T[]): T[] {
  return lines
    .filter((l) => l.comboOf === null)
    .flatMap((l) => [l, ...lines.filter((part) => part.comboOf === l.id)]);
}

/** `costs`: the owner only — what dishes cost is not the cashier's business. */
function orderPayload(
  row: OrderRow,
  prices: boolean,
  creator: string,
  costs = false,
): OrderPayload {
  return {
    id: row.id,
    branch: row.branch,
    number: row.number,
    type: row.type,
    status: row.status,
    table: row.table,
    waiter: row.waiter
      ? { id: row.waiter.id, name: `${row.waiter.firstName} ${row.waiter.lastName}`.trim() }
      : null,
    customer_name: row.customerName,
    customer_phone: row.customerPhone,
    customer: row.customer,
    delivery_address: row.deliveryAddress,
    channel: row.channel as OrderPayload['channel'],
    zone: row.zone,
    app: row.app ? { ...row.app, reference: row.appReference } : null,
    pay_on: (row.payOn as 'cash' | 'card' | null) ?? null,
    rider: row.rider
      ? { id: row.rider.id, name: `${row.rider.firstName} ${row.rider.lastName}`.trim() }
      : null,
    out_at: iso(row.outAt),
    paid_by: (row.paidBy as 'cash' | 'card' | null) ?? null,
    notes: row.notes,
    items: withParts(row.items).map((line) => {
      const options = (Array.isArray(line.options)
        ? line.options
        : []) as unknown as StoredOption[];
      return {
        id: line.id,
        menu_item_id: line.menuItemId,
        name: line.name,
        size_name: line.sizeName,
        combo_of: line.comboOf,
        quantity: line.quantity,
        options: options.map((o) => ({
          kind: o.kind,
          name: o.name,
          ...(o.group ? { group: o.group } : {}),
          ...(o.dish ? { dish: true as const } : {}),
          ...(prices ? { price: o.price } : {}),
        })),
        notes: line.notes,
        image_version: line.menuItem?.imageKey ? line.menuItem.imageVersion : null,
        category: line.menuItem
          ? {
              id: line.menuItem.category.id,
              name: line.menuItem.category.name,
              sort_order: line.menuItem.category.sortOrder,
            }
          : null,
        ...(prices
          ? {
              unit_price: money(line.unitPrice).toString(),
              line_total: money(line.lineTotal).toString(),
              ...(line.offerName
                ? {
                    offer: line.offerName,
                    full_price: money(line.fullPrice ?? line.unitPrice).toString(),
                  }
                : {}),
              paid_quantity: line.paidParts.reduce((sum, p) => sum + p.quantity, 0),
            }
          : {}),
        station: line.station,
        made_at: iso(line.madeAt),
        prep: line.menuItem?.prepInstructions ?? null,
      };
    }),
    created_by: creator,
    created_at: row.createdAt.toISOString(),
    preparing_at: iso(row.preparingAt),
    ready_at: iso(row.readyAt),
    fulfilled_at: iso(row.fulfilledAt),
    cancelled_at: iso(row.cancelledAt),
    cancel_reason: row.cancelReason,
    merged_into: row.mergedInto,
    ...(prices
      ? {
          e_receipt: row.etaReceipts[0] ?? null,
          totals: {
            subtotal: money(row.subtotal).toString(),
            discount: money(row.discount).toString(),
            discount_reason: row.discountReason,
            reward: money(row.reward).toString(),
            delivery_fee: money(row.deliveryFee).toString(),
            service: money(row.service).toString(),
            tax: money(row.tax).toString(),
            total: money(row.total).toString(),
            ...(costs && row.appCommission !== null
              ? { app_commission: money(row.appCommission).toString() }
              : {}),
            tax_rate: money(row.taxRate).toString(),
            service_rate: money(row.serviceRate).toString(),
            ...(costs ? { cost: row.cost === null ? null : money(row.cost).toString() } : {}),
          },
          payment: paymentOf(row),
        }
      : {}),
  };
}

function paymentOf(row: OrderRow): NonNullable<OrderPayload['payment']> {
  const summary = summarize(
    money(row.total),
    row.payments.map((p) => ({
      methodId: p.methodId,
      kind: p.methodKind,
      amount: money(p.amount),
    })),
  );
  return {
    status: summary.status,
    paid: summary.paid.toString(),
    refunded: summary.refunded.toString(),
    due: summary.due.toString(),
    lines: row.payments.map((p) => ({
      id: p.id,
      type: p.type,
      method_id: p.methodId,
      method: p.method.name,
      kind: p.methodKind,
      amount: money(p.amount).toString(),
      tip: money(p.tip).toString(),
      reason: p.reason,
      at: p.createdAt.toISOString(),
    })),
  };
}

/** How long a till may keep an order it could not send. */
const OFFLINE_HOURS = 48;

/** A choice is on sale while it is, and while the dish it stands for is. */
export function choiceSellable(choice: {
  readonly available: boolean;
  readonly menuItem: { readonly available: boolean; readonly archivedAt: Date | null } | null;
}): boolean {
  return (
    choice.available &&
    (choice.menuItem === null || (choice.menuItem.available && choice.menuItem.archivedAt === null))
  );
}

/** What making a combo's dish needs. */
const COMBO_DISH = {
  select: {
    id: true,
    name: true,
    available: true,
    archivedAt: true,
    category: { select: { stationId: true } },
  },
} as const;

function invalidTransition(): AppException {
  return new AppException(ERROR_CODES.INVALID_STATUS_TRANSITION, 409);
}

@Injectable()
export class RestaurantOrdersService extends TenantScopedService {
  private readonly logger = new Logger(RestaurantOrdersService.name);

  constructor(
    @Inject(PRISMA_CLIENT) prisma: PrismaClient,
    @Inject(AuditDispatcher) private readonly audit: AuditDispatcher,
    @Inject(RestaurantEvents) private readonly events: RestaurantEvents,
    @Inject(StockLedgerService) private readonly ledger: StockLedgerService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    super(prisma, audit);
  }

  // -------------------------------------------------------------------------
  // Create
  // -------------------------------------------------------------------------

  async create(
    ctx: AuthContext,
    dto: CreateOrderDto,
    origin: RequestOrigin,
    /** An order from the branch's order page: its fee, smallest order and how it will be paid. */
    online?: {
      readonly deliveryFee: Decimal;
      readonly minOrder: Decimal;
      readonly payOn: 'cash' | 'card';
    },
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    let result: OrderPayload;
    try {
      result = await this.tenant(ctx, async (tx) => {
        const access = await resolveAccess(tx, ctx);
        requireAction(access, 'orders.create');
        const existing = await tx.restaurantOrder.findFirst({
          where: { clientKey: dto.client_key },
          select: { id: true },
        });
        if (existing) return this.load(tx, ctx, access, existing.id);

        const branchId = await resolveBranch(tx, access, dto.branch_id);
        const branch = await tx.restaurantBranch.findFirstOrThrow({ where: { id: branchId } });
        const settings = await tx.restaurantSettings.findUnique({
          where: { companyId: ctx.companyId },
        });
        // Paid at the counter: only someone who takes money may send payments with the order.
        if (dto.payments) requireAction(access, 'payments.take');

        // Kept by a till that had no connection: priced as of then, sent now.
        const takenAt = dto.taken_at && !online ? new Date(dto.taken_at) : null;
        if (
          takenAt &&
          (takenAt.getTime() > Date.now() + 5 * 60_000 ||
            takenAt.getTime() < Date.now() - OFFLINE_HOURS * 3_600_000)
        )
          throw fieldError({ taken_at: ['invalid'] });

        // A delivery app's order: its courier collects it, and the app has the money.
        const app = dto.app_id
          ? await tx.deliveryApp.findFirst({ where: { id: dto.app_id, archivedAt: null } })
          : null;
        if (dto.app_id && !app) throw fieldError({ app_id: ['not_found'] });
        if (app) {
          if (dto.type !== 'takeaway') throw fieldError({ type: ['invalid'] });
          if (dto.payments) throw fieldError({ payments: ['not_allowed'] });
          requireAction(access, 'payments.take');
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM delivery_apps WHERE id = ${app.id}::uuid FOR UPDATE`,
          );
          // The same app order typed in twice is one order, not two.
          if (
            dto.app_reference &&
            (await tx.restaurantOrder.findFirst({
              where: {
                appId: app.id,
                appReference: { equals: dto.app_reference, mode: 'insensitive' },
                status: { not: 'cancelled' },
                createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) },
              },
              select: { id: true },
            }))
          )
            throw fieldError({ app_reference: ['already_taken'] });
        }

        // The delivery area sets the fee, wherever the order came from.
        let zone: { id: string; fee: Decimal; minOrder: Decimal } | null = null;
        if (dto.type === 'delivery') {
          const zones = await tx.deliveryZone.findMany({ where: { branchId, archivedAt: null } });
          const chosen = zones.find((z) => z.id === dto.zone_id);
          if (dto.zone_id && !chosen) throw fieldError({ zone_id: ['not_found'] });
          if (zones.length > 0 && !chosen) throw fieldError({ zone_id: ['required'] });
          if (chosen)
            zone = { id: chosen.id, fee: money(chosen.fee), minOrder: money(chosen.minOrder) };
        }

        // Phase 3: the customer, from the company's one list.
        const customer = dto.customer_id
          ? await tx.storeCustomer.findFirst({
              where: { id: dto.customer_id, archivedAt: null },
              select: { id: true, name: true, phone: true },
            })
          : null;
        if (dto.customer_id && !customer) throw fieldError({ customer_id: ['not_found'] });

        // The table and the waiter, for dine-in.
        let tableId: string | null = null;
        let waiterId: string | null = null;
        if (dto.type === 'dine_in') {
          const table = await tx.restaurantTable.findFirst({
            where: { id: dto.table_id ?? '', branchId, archivedAt: null },
            select: { id: true, defaultWaiterId: true },
          });
          if (!table) throw fieldError({ table_id: ['not_found'] });
          tableId = table.id;
          waiterId = dto.waiter_id !== undefined ? dto.waiter_id : table.defaultWaiterId;
          if (waiterId) {
            const waiter = await tx.restaurantStaff.findFirst({
              where: {
                employeeId: waiterId,
                branchId,
                role: 'waiter',
                active: true,
                employee: { status: 'active' },
              },
              select: { employeeId: true },
            });
            // A default waiter who has since left the branch is simply not assigned.
            if (!waiter) {
              if (dto.waiter_id) throw fieldError({ waiter_id: ['invalid'] });
              waiterId = null;
            }
          }
        }

        // Price every line from the menu as it is now.
        const itemIds = [...new Set(dto.items.map((l) => l.menu_item_id))];
        const menuItems = await tx.menuItem.findMany({
          where: { id: { in: itemIds }, archivedAt: null, category: { archivedAt: null } },
          include: {
            sizes: true,
            options: true,
            category: { select: { stationId: true } },
            groups: {
              where: { group: { archivedAt: null } },
              orderBy: { sortOrder: 'asc' },
              include: {
                group: {
                  include: {
                    choices: {
                      where: { archivedAt: null },
                      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                      include: { menuItem: COMBO_DISH, size: { select: { name: true } } },
                    },
                  },
                },
              },
            },
          },
        });
        const byId = new Map(menuItems.map((m) => [m.id, m]));
        const { running } = await offersAt(tx, ctx.companyId, takenAt ?? new Date());
        const lines = dto.items.map((line, index) => {
          const item = byId.get(line.menu_item_id);
          if (!item) throw fieldError({ [`items.${String(index)}.menu_item_id`]: ['not_found'] });
          if (!item.available)
            throw fieldError({ [`items.${String(index)}.menu_item_id`]: ['not_active'] });
          let basePrice = money(item.price);
          let sizeName: string | null = null;
          let sizeId: string | null = null;
          if (item.sizes.length > 0) {
            const size = item.sizes.find((s) => s.id === line.size_id);
            if (!size) throw fieldError({ [`items.${String(index)}.size_id`]: ['required'] });
            basePrice = money(size.price);
            sizeName = size.name;
            sizeId = size.id;
          } else if (line.size_id) {
            throw fieldError({ [`items.${String(index)}.size_id`]: ['invalid'] });
          }
          // Happy hour: the menu price less the offer; extras and choices keep theirs.
          const offer = offerFor(running, item);
          const fullPrice = basePrice;
          if (offer) basePrice = offerPrice(basePrice, offer.percent);
          const optionIds = [...new Set(line.option_ids ?? [])];
          const options = optionIds.map((optionId) => {
            const option = item.options.find((o) => o.id === optionId);
            if (!option) throw fieldError({ [`items.${String(index)}.option_ids`]: ['invalid'] });
            return option;
          });
          const checked = checkChoices(
            item.groups.map((g) => ({
              id: g.group.id,
              name: g.group.name,
              minChoices: g.group.minChoices,
              maxChoices: g.group.maxChoices,
              choices: g.group.choices.map((c) => ({
                id: c.id,
                name: c.name,
                price: money(c.price),
                available: choiceSellable(c),
              })),
            })),
            line.choice_ids ?? [],
          );
          if ('problem' in checked) {
            // A group's own fault names the group, so the till can point at it.
            throw fieldError(
              'groupId' in checked
                ? { [`items.${String(index)}.groups.${checked.groupId}`]: [checked.problem] }
                : { [`items.${String(index)}.choice_ids`]: [checked.problem] },
            );
          }
          const priced = priceLine({
            basePrice,
            optionPrices: [
              ...options.map((o) => money(o.price)),
              ...checked.chosen.map((c) => c.price),
            ],
            quantity: line.quantity,
          });
          const dishes = item.groups.flatMap((g) => g.group.choices);
          return {
            id: generateId(),
            offerName: offer?.name ?? null,
            fullPrice: offer ? priced.unitPrice.add(fullPrice.subtract(basePrice)) : null,
            // A combo's dishes: each is made at its own station.
            parts: checked.chosen.flatMap((c) => {
              const choice = dishes.find((d) => d.id === c.choiceId);
              return choice?.menuItem
                ? [
                    {
                      item: choice.menuItem,
                      sizeName: choice.size?.name ?? null,
                      stationId: choice.menuItem.category.stationId,
                    },
                  ]
                : [];
            }),
            item,
            sizeName,
            sizeId,
            quantity: line.quantity,
            notes: line.notes ?? null,
            stationId: item.category.stationId,
            choiceIds: checked.chosen.map((c) => c.choiceId),
            options: [
              ...options.map(
                (o): StoredOption => ({
                  kind: o.kind,
                  name: o.name,
                  price: money(o.price).toString(),
                }),
              ),
              ...checked.chosen.map(
                (c): StoredOption => ({
                  kind: 'choice',
                  group: c.group,
                  name: c.name,
                  price: c.price.toString(),
                  choice_id: c.choiceId,
                  ...(dishes.find((d) => d.id === c.choiceId)?.menuItem ? { dish: true } : {}),
                }),
              ),
            ],
            ...priced,
          };
        });

        // A full stamp card gives one unit of a qualifying line free.
        const program = dto.redeem_line !== undefined ? await activeProgram(tx) : null;
        let reward = Decimal.zero(MONEY_SCALE);
        if (dto.redeem_line !== undefined) {
          const line = lines[dto.redeem_line];
          const problem = rewardProblem({
            hasCustomer: customer !== null,
            programActive: program !== null,
            lineExists: line !== undefined,
            lineQualifies:
              line !== undefined && program !== null && program.itemIds.has(line.item.id),
            stamps: customer && program ? await stampsOf(tx, program.id, customer.id) : 0,
            needed: program?.stampsNeeded ?? 0,
          });
          if (problem === 'required') throw fieldError({ customer_id: ['required'] });
          if (problem) throw fieldError({ redeem_line: [problem] });
          if (line) reward = line.unitPrice;
        }
        const manual = dto.discount ? money(dto.discount) : Decimal.zero(MONEY_SCALE);

        const totals = orderTotals({
          lines: lines.map((l) => l.lineTotal),
          discount: manual.add(reward),
          type: dto.type,
          taxRate: money(branch.taxRate),
          serviceRate: money(branch.serviceRate),
          pricesIncludeTax: settings?.pricesIncludeTax ?? false,
        });
        if (totals === 'discount_too_large') throw fieldError({ discount: ['invalid'] });
        // A discount always says why; above the company's limit a supervisor approves it.
        const discountReason = manual.isPositive()
          ? await resolveReason(
              tx,
              'discount',
              dto.discount_reason_id,
              dto.discount_note,
              'discount_note',
            )
          : null;
        const discountApprovedBy = discountNeedsApproval(
          manual,
          totals.subtotal,
          settings?.discountLimit ? money(settings.discountLimit) : null,
        )
          ? can(access, 'discounts.approve')
            ? ctx.userId
            : await checkApproval(tx, this.redis, ctx.companyId, branchId, dto.approval)
          : null;
        if (online && totals.subtotal.compare(zone?.minOrder ?? online.minOrder) < 0)
          throw fieldError({ items: ['too_small'] });
        // Delivery: the fee is inside what the customer pays (outside VAT and service).
        const deliveryFee =
          zone?.fee ??
          (online && dto.type === 'delivery' ? online.deliveryFee : Decimal.zero(MONEY_SCALE));
        const grandTotal = totals.total.add(deliveryFee);
        // What the app owes is counted at once, in its own payment method.
        const payments =
          app && grandTotal.isPositive()
            ? [{ method_id: app.methodId, amount: grandTotal.toString() }]
            : dto.payments;
        const paying = payments
          ? await this.counterPayments(
              tx,
              ctx,
              branchId,
              payments,
              grandTotal,
              settings?.tips ?? false,
            )
          : null;

        // Phase R2: what the order consumes, and what each line cost.
        const id = generateId();
        const recipes = await recipesOf(tx, itemIds);
        // The cafe: a choice adds to the recipe, or puts a product in place of one.
        const choiceLines = await choiceRecipesOf(
          tx,
          lines.flatMap((l) => l.choiceIds),
        );
        const sold = lines.map((l) => ({
          recipe: unitRecipe(recipes.get(l.item.id) ?? [], l.sizeId, l.choiceIds, choiceLines),
          quantity: l.quantity,
        }));
        const used = totalUse(sold);
        const stock =
          branch.warehouseId !== null && used.size > 0
            ? await this.deduct(tx, ctx, branch.warehouseId, id, used)
            : null;
        const unitCosts = stock ?? (await productCosts(tx, [...used.keys()]));
        const lineCosts = sold.map((l) => recipeCost(l.recipe, l.quantity, unitCosts));
        const known = lineCosts.filter((c): c is Decimal => c !== null);
        const orderCost =
          known.length === 0 ? null : known.reduce((sum, c) => sum.add(c), money('0'));

        // The branch row is locked by this update until commit, so numbers never repeat.
        const counter = await tx.restaurantBranch.update({
          where: { id: branchId },
          data: { nextOrderNumber: { increment: 1 } },
          select: { nextOrderNumber: true },
        });
        const number = counter.nextOrderNumber - 1;
        await tx.restaurantOrder.create({
          data: {
            id,
            companyId: ctx.companyId,
            branchId,
            number,
            type: dto.type,
            tableId,
            waiterId,
            customerName: dto.customer_name ?? customer?.name ?? null,
            customerPhone: dto.customer_phone ?? customer?.phone ?? null,
            customerId: customer?.id ?? null,
            reward: reward.toString(),
            deliveryAddress: dto.type === 'delivery' ? (dto.delivery_address ?? null) : null,
            notes: dto.notes ?? null,
            subtotal: totals.subtotal.toString(),
            discount: totals.discount.toString(),
            discountReasonId: discountReason?.id ?? null,
            discountReason: discountReason?.text ?? null,
            discountApprovedBy,
            tax: totals.tax.toString(),
            service: totals.service.toString(),
            total: grandTotal.toString(),
            channel: online ? 'online' : app ? 'app' : 'pos',
            zoneId: zone?.id ?? null,
            appId: app?.id ?? null,
            appReference: app ? (dto.app_reference ?? null) : null,
            appCommission: app ? percentOf(grandTotal, money(app.commission)).toString() : null,
            ...(takenAt ? { createdAt: takenAt } : {}),
            deliveryFee: deliveryFee.toString(),
            payOn: online?.payOn ?? null,
            taxRate: branch.taxRate,
            serviceRate: branch.serviceRate,
            clientKey: dto.client_key,
            createdBy: ctx.userId,
            cost: orderCost === null ? null : orderCost.toString(),
            stockDeductedAt: stock === null ? null : new Date(),
            // Nothing to pay (a free item alone) is paid as it is taken.
            ...(paying || grandTotal.isZero() ? { paidAt: new Date() } : {}),
          },
        });
        await tx.restaurantOrderItem.createMany({
          data: lines.map((l, index) => ({
            id: l.id,
            offerName: l.offerName,
            fullPrice: l.fullPrice?.toString() ?? null,
            companyId: ctx.companyId,
            orderId: id,
            menuItemId: l.item.id,
            name: l.item.name,
            sizeName: l.sizeName,
            unitPrice: l.unitPrice.toString(),
            quantity: l.quantity,
            lineTotal: l.lineTotal.toString(),
            options: l.options as unknown as Prisma.InputJsonValue,
            notes: l.notes,
            sortOrder: index,
            cost: lineCosts[index]?.toString() ?? null,
            stationId: l.stationId,
          })),
        });
        const parts = lines.flatMap((l, index) =>
          l.parts.map((part) => ({ line: l, index, part })),
        );
        if (parts.length > 0) {
          await tx.restaurantOrderItem.createMany({
            data: parts.map(({ line, index, part }) => ({
              id: generateId(),
              companyId: ctx.companyId,
              orderId: id,
              comboOf: line.id,
              menuItemId: part.item.id,
              name: part.item.name,
              sizeName: part.sizeName,
              unitPrice: '0',
              quantity: line.quantity,
              lineTotal: '0',
              sortOrder: index,
              stationId: part.stationId,
            })),
          });
        }
        if (paying) {
          await tx.restaurantOrderPayment.createMany({
            data: paying.map((p, index) => ({
              id: generateId(),
              companyId: ctx.companyId,
              orderId: id,
              shiftId: p.shiftId,
              methodId: p.methodId,
              methodKind: p.kind,
              type: 'payment' as const,
              amount: p.amount.toString(),
              tip: p.tip.toString(),
              // One key per payment, all derived from the order's own.
              clientKey: `${dto.client_key.slice(0, 56)}:p${String(index)}`,
              createdBy: ctx.userId,
            })),
          });
        }
        // The stamp card: use a full card now; earn once the order is paid.
        if (program && customer && dto.redeem_line !== undefined) {
          await useCard(tx, ctx, this.audit, {
            program,
            customerId: customer.id,
            orderId: id,
            item: lines[dto.redeem_line]?.item.name ?? '',
            reward: reward.toString(),
          });
        }
        if ((paying || grandTotal.isZero()) && customer) await earnFor(tx, ctx, id);
        // Paid at the counter: its e-receipt goes out with it.
        if (paying) await issueOrderReceipt(tx, ctx.companyId, id, 'sale');
        await tx.restaurantOrderEvent.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            orderId: id,
            fromStatus: null,
            toStatus: 'new',
            actorId: ctx.userId,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_ORDER_CREATED',
          entityType: 'restaurant_order',
          entityId: id,
          newValues: {
            branch_id: branchId,
            number,
            type: dto.type,
            total: grandTotal.toString(),
            lines: lines.length,
            ...(app ? { app: app.name, app_reference: dto.app_reference ?? null } : {}),
            ...(takenAt ? { taken_offline_at: takenAt.toISOString() } : {}),
            ...(discountReason
              ? {
                  discount: manual.toString(),
                  discount_reason: discountReason.text,
                  ...(discountApprovedBy ? { discount_approved_by: discountApprovedBy } : {}),
                }
              : {}),
            ...(orderCost === null ? {} : { cost: orderCost.toString() }),
            ...(stock === null ? {} : { stock_deducted: used.size }),
            ...(paying
              ? {
                  paid_at_counter: paying.map((p) => ({
                    method: p.name,
                    amount: p.amount.toString(),
                    tip: p.tip.toString(),
                  })),
                }
              : {}),
          },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        event = this.event('created', ctx.companyId, {
          id,
          branchId,
          number,
          type: dto.type,
          status: 'new',
          waiterId,
        });
        return this.load(tx, ctx, access, id);
      });
    } catch (error) {
      // Two taps raced past the check above: the unique key kept one order; return it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const retry = await this.tenant(ctx, async (tx) => {
          const access = await resolveAccess(tx, ctx);
          const existing = await tx.restaurantOrder.findFirst({
            where: { clientKey: dto.client_key },
            select: { id: true },
          });
          return existing ? this.load(tx, ctx, access, existing.id) : null;
        });
        if (retry) return retry;
      }
      throw error;
    }
    if (event) await this.events.publish(event);
    return result;
  }

  // -------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------

  list(ctx: AuthContext, query: OrdersQueryDto): Promise<OrderPayload[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      const where = await this.viewWhere(tx, ctx, access, query.view);
      const branchId = await resolveBranch(tx, access, query.branch_id);
      const history = query.view === 'history';
      // The cafe's station screens: orders with a line for that station (or for any).
      const station =
        query.view === 'kitchen' && query.station_id
          ? { items: { some: { OR: [{ stationId: query.station_id }, { stationId: null }] } } }
          : {};
      const rows = await tx.restaurantOrder.findMany({
        where: { branchId, ...where, ...station },
        include: ORDER_INCLUDE,
        orderBy: history ? { createdAt: 'desc' } : { createdAt: 'asc' },
        take: query.limit ?? (history ? 100 : 200),
      });
      // A rider sees what to collect at the door.
      const prices = can(access, 'orders.prices') || query.view === 'rides';
      const creators = await this.creatorNames(
        tx,
        rows.map((r) => r.createdBy),
      );
      return rows.map((row) =>
        orderPayload(row, prices, creators.get(row.createdBy) ?? '', access.owner),
      );
    });
  }

  /** Which orders a view holds, and who may open it. */
  private async viewWhere(
    tx: TenantClient,
    ctx: AuthContext,
    access: RestaurantAccess,
    view: OrderView,
  ): Promise<Prisma.RestaurantOrderWhereInput> {
    switch (view) {
      case 'active':
        requireAction(access, 'orders.view');
        return { status: { in: [...ACTIVE_STATUSES] } };
      case 'kitchen':
        requireAction(access, 'kitchen.view');
        return { status: { in: [...ACTIVE_STATUSES] } };
      case 'waiter':
        requireAction(access, 'waiter.view');
        return { type: 'dine_in', status: { in: [...ACTIVE_STATUSES] } };
      case 'pickup':
        if (!can(access, 'pickup') && !can(access, 'deliver')) requireAction(access, 'pickup');
        return { type: { in: ['takeaway', 'delivery'] }, status: { in: [...ACTIVE_STATUSES] } };
      case 'delivery':
        // The delivery screen: delivery orders cooking, ready, out, and delivered but not yet paid.
        requireAction(access, 'delivery.manage');
        return {
          type: 'delivery',
          OR: [
            { status: { in: [...ACTIVE_STATUSES] } },
            { status: 'delivered', paidAt: null, riderId: { not: null } },
          ],
        };
      case 'rides':
        // A rider's own run: given to them, and delivered but not yet handed in.
        requireAction(access, 'delivery.ride');
        return {
          type: 'delivery',
          riderId: ctx.callerEmployeeId ?? '',
          OR: [{ status: { in: [...ACTIVE_STATUSES] } }, { status: 'delivered', paidAt: null }],
        };
      case 'history': {
        if (
          !can(access, 'orders.view') &&
          !can(access, 'kitchen.view') &&
          !can(access, 'waiter.view')
        ) {
          requireAction(access, 'orders.view');
        }
        const since = await this.startOfToday(tx, ctx);
        const finished: OrderStatus[] = ['served', 'picked_up', 'delivered', 'cancelled'];
        if (can(access, 'orders.view'))
          return { createdAt: { gte: since }, status: { in: finished } };
        // The kitchen's "done" list, and a waiter's served tables.
        if (can(access, 'kitchen.view'))
          return { readyAt: { gte: since }, status: { in: ['served', 'picked_up', 'delivered'] } };
        return { type: 'dine_in', fulfilledAt: { gte: since }, status: 'served' };
      }
    }
  }

  private async startOfToday(tx: TenantClient, ctx: AuthContext): Promise<Date> {
    const company = await tx.company.findUnique({
      where: { id: ctx.companyId },
      select: { timezone: true },
    });
    const zone = company?.timezone ?? 'Africa/Cairo';
    return instantAt(calendarDateIn(new Date(), zone), 0, zone);
  }

  get(ctx: AuthContext, id: string): Promise<OrderPayload> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      return this.load(tx, ctx, access, id, true);
    });
  }

  /** One order the caller may see — in their branch, through one of their views — else 404. */
  private async load(
    tx: TenantClient,
    ctx: AuthContext,
    access: RestaurantAccess,
    id: string,
    withHistory = false,
  ): Promise<OrderPayload> {
    if (!access.enabled) throw notFound();
    const row = await tx.restaurantOrder.findFirst({
      where: { id, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
      include: ORDER_INCLUDE,
    });
    if (!row) throw notFound();
    const riding =
      can(access, 'delivery.ride') && row.riderId !== null && row.riderId === ctx.callerEmployeeId;
    const visible =
      can(access, 'orders.view') ||
      can(access, 'kitchen.view') ||
      (can(access, 'waiter.view') && row.type === 'dine_in') ||
      ((can(access, 'pickup') || can(access, 'deliver')) && row.type !== 'dine_in') ||
      (can(access, 'delivery.manage') && row.type === 'delivery') ||
      riding;
    if (!visible) throw notFound();
    const prices = can(access, 'orders.prices') || riding;
    const creators = await this.creatorNames(tx, [row.createdBy]);
    const payload = orderPayload(row, prices, creators.get(row.createdBy) ?? '', access.owner);
    if (!withHistory) return payload;
    const events = await tx.restaurantOrderEvent.findMany({
      where: { orderId: id },
      orderBy: { createdAt: 'asc' },
    });
    const actors = await this.creatorNames(
      tx,
      events.map((e) => e.actorId),
    );
    return {
      ...payload,
      history: events.map((e) => ({
        from: e.fromStatus,
        to: e.toStatus,
        at: e.createdAt.toISOString(),
        by: actors.get(e.actorId) ?? '',
        note: e.note,
      })),
    };
  }

  /** Display names of the users who created or changed orders. */
  private async creatorNames(
    tx: TenantClient,
    userIds: readonly string[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const users = await tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
    });
    return new Map(
      users.map((u) => [
        u.id,
        u.employee ? `${u.employee.firstName} ${u.employee.lastName}`.trim() : u.email,
      ]),
    );
  }

  // -------------------------------------------------------------------------
  // Change
  // -------------------------------------------------------------------------

  async setStatus(
    ctx: AuthContext,
    id: string,
    to: OrderStatus,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.enabled) throw notFound();
      const row = await this.lock(tx, access, id);
      const action = transitionAction(row.type, row.status, to);
      if (!action) throw invalidTransition();
      requireAction(access, action);
      const now = new Date();
      const data: Prisma.RestaurantOrderUpdateInput = { status: to };
      if (to === 'preparing' && !row.preparingAt) data.preparingAt = now;
      if (to === 'ready') data.readyAt = now;
      if (row.status === 'ready' && to === 'preparing') data.readyAt = null;
      if (to === 'new') data.preparingAt = null;
      if (to === 'served' || to === 'picked_up' || to === 'delivered') data.fulfilledAt = now;
      await tx.restaurantOrder.update({ where: { id }, data });
      await tx.restaurantOrderEvent.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          orderId: id,
          fromStatus: row.status,
          toStatus: to,
          actorId: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_ORDER_STATUS_CHANGED',
        entityType: 'restaurant_order',
        entityId: id,
        oldValues: { status: row.status },
        newValues: { status: to },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      event = this.event('status', ctx.companyId, { ...row, status: to });
      return this.load(tx, ctx, access, id, true);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  async cancel(
    ctx: AuthContext,
    id: string,
    given: { readonly reason?: string | undefined; readonly reason_id?: string | undefined },
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'orders.cancel');
      const row = await this.lock(tx, access, id);
      if (!cancellable(row.status)) throw invalidTransition();
      // Phase R3: money taken is given back first, as a refund with a reason.
      const held = await tx.restaurantOrderPayment.aggregate({
        where: { orderId: id },
        _sum: { amount: true },
      });
      if (held._sum.amount !== null && !money(held._sum.amount).isZero())
        throw new AppException(ERROR_CODES.ORDER_HAS_PAYMENTS, 409);
      const reason = (await resolveReason(tx, 'cancel', given.reason_id, given.reason, 'reason'))
        .text;
      // Phase R2: nothing was cooked yet, so the ingredients go back.
      const restore =
        row.status === 'new' && row.stockDeductedAt !== null && row.stockRestoredAt === null;
      const restored = restore ? await this.restore(tx, ctx, id) : 0;
      // Phase 3: stamps earned come off, and stamps used come back.
      const stampsBack = await giveBack(tx, ctx, id);
      await tx.restaurantOrder.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelReason: reason,
          ...(restore ? { stockRestoredAt: new Date() } : {}),
        },
      });
      await tx.restaurantOrderEvent.create({
        data: {
          id: generateId(),
          companyId: ctx.companyId,
          orderId: id,
          fromStatus: row.status,
          toStatus: 'cancelled',
          actorId: ctx.userId,
          note: reason,
        },
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_ORDER_CANCELLED',
        entityType: 'restaurant_order',
        entityId: id,
        oldValues: { status: row.status },
        newValues: {
          status: 'cancelled',
          ...(restore ? { stock_restored: restored } : {}),
          ...(stampsBack !== 0 ? { stamps_back: stampsBack } : {}),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      event = this.event('status', ctx.companyId, { ...row, status: 'cancelled' });
      return this.load(tx, ctx, access, id, true);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  async setWaiter(
    ctx: AuthContext,
    id: string,
    waiterId: string | null,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'waiter.assign');
      const row = await this.lock(tx, access, id);
      if (row.type !== 'dine_in' || !ACTIVE_STATUSES.includes(row.status))
        throw invalidTransition();
      if (waiterId) {
        const waiter = await tx.restaurantStaff.findFirst({
          where: { employeeId: waiterId, branchId: row.branchId, role: 'waiter', active: true },
          select: { employeeId: true },
        });
        if (!waiter) throw fieldError({ waiter_id: ['invalid'] });
      }
      await tx.restaurantOrder.update({ where: { id }, data: { waiterId } });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_ORDER_WAITER_CHANGED',
        entityType: 'restaurant_order',
        entityId: id,
        oldValues: { waiter_id: row.waiterId },
        newValues: { waiter_id: waiterId },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      event = this.event('updated', ctx.companyId, { ...row, waiterId });
      return this.load(tx, ctx, access, id, true);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  // -------------------------------------------------------------------------
  // Tables: move an order, join two bills
  // -------------------------------------------------------------------------

  /** The guests moved: the order follows them to another table of the branch. */
  async moveTable(
    ctx: AuthContext,
    id: string,
    tableId: string,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'tables.move');
      const row = await this.lock(tx, access, id);
      // Served guests may still move before they pay.
      const seated =
        ACTIVE_STATUSES.includes(row.status) || (row.status === 'served' && row.paidAt === null);
      if (row.type !== 'dine_in' || !seated) throw invalidTransition();
      const table = await tx.restaurantTable.findFirst({
        where: { id: tableId, branchId: row.branchId, archivedAt: null },
        select: { id: true, label: true },
      });
      if (!table) throw fieldError({ table_id: ['not_found'] });
      if (table.id !== row.tableId) {
        await tx.restaurantOrder.update({ where: { id }, data: { tableId: table.id } });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_ORDER_TABLE_CHANGED',
          entityType: 'restaurant_order',
          entityId: id,
          oldValues: { table_id: row.tableId },
          newValues: { table_id: table.id, table: table.label },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
        event = this.event('updated', ctx.companyId, row);
      }
      return this.load(tx, ctx, access, id, true);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  /**
   * One bill for two tables: `sourceId`'s lines join order `id`, which is
   * priced again with both discounts, and the source closes pointing at it.
   * Only unpaid dine-in orders of one branch, at the same stage (both still
   * cooking, or both done), and never one that used a stamp card.
   */
  async merge(
    ctx: AuthContext,
    id: string,
    sourceId: string,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    const events: OrderEvent[] = [];
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'tables.move');
      if (id === sourceId) throw fieldError({ order_id: ['invalid'] });
      // Always in one order, so two tills merging the same pair cannot deadlock.
      const rows = new Map<string, Awaited<ReturnType<RestaurantOrdersService['lock']>>>();
      for (const each of [id, sourceId].sort()) rows.set(each, await this.lock(tx, access, each));
      const target = rows.get(id);
      const source = rows.get(sourceId);
      if (!target || !source) throw notFound();
      if (target.branchId !== source.branchId) throw fieldError({ order_id: ['invalid'] });
      if (target.type !== 'dine_in' || source.type !== 'dine_in')
        throw fieldError({ order_id: ['not_allowed'] });
      const status = mergedStatus(target.status, source.status);
      if (!status) throw fieldError({ order_id: ['not_ready'] });
      const orders = await tx.restaurantOrder.findMany({
        where: { id: { in: [id, sourceId] } },
        include: {
          items: { select: { id: true, lineTotal: true, sortOrder: true } },
          payments: { select: { id: true }, take: 1 },
        },
      });
      const a = orders.find((o) => o.id === id);
      const b = orders.find((o) => o.id === sourceId);
      if (!a || !b) throw notFound();
      if ([a, b].some((o) => o.payments.length > 0 || o.paidAt !== null))
        throw new AppException(ERROR_CODES.ORDER_HAS_PAYMENTS, 409);
      if ([a, b].some((o) => money(o.reward).isPositive()))
        throw fieldError({ order_id: ['not_allowed'] });

      const settings = await tx.restaurantSettings.findUnique({
        where: { companyId: ctx.companyId },
        select: { pricesIncludeTax: true },
      });
      const totals = orderTotals({
        lines: [...a.items, ...b.items].map((l) => money(l.lineTotal)),
        discount: money(a.discount).add(money(b.discount)),
        type: 'dine_in',
        taxRate: money(a.taxRate),
        serviceRate: money(a.serviceRate),
        pricesIncludeTax: settings?.pricesIncludeTax ?? false,
      });
      if (totals === 'discount_too_large') throw fieldError({ order_id: ['invalid'] });

      const after = Math.max(-1, ...a.items.map((l) => l.sortOrder));
      for (const [index, line] of [...b.items]
        .sort((x, y) => x.sortOrder - y.sortOrder)
        .entries()) {
        await tx.restaurantOrderItem.update({
          where: { id: line.id },
          data: { orderId: id, sortOrder: after + 1 + index },
        });
      }
      const now = new Date();
      const joined = (x: string | null, y: string | null, max: number): string | null =>
        [x, y].filter(Boolean).join(' — ').slice(0, max) || null;
      await tx.restaurantOrder.update({
        where: { id },
        data: {
          status,
          subtotal: totals.subtotal.toString(),
          discount: totals.discount.toString(),
          service: totals.service.toString(),
          tax: totals.tax.toString(),
          total: totals.total.toString(),
          discountReason: joined(a.discountReason, b.discountReason, 300),
          discountReasonId: a.discountReasonId ?? b.discountReasonId,
          discountApprovedBy: a.discountApprovedBy ?? b.discountApprovedBy,
          notes: joined(a.notes, b.notes, 500),
          customerId: a.customerId ?? b.customerId,
          customerName: a.customerName ?? b.customerName,
          customerPhone: a.customerPhone ?? b.customerPhone,
          cost:
            a.cost === null && b.cost === null
              ? null
              : money(a.cost ?? '0')
                  .add(money(b.cost ?? '0'))
                  .toString(),
          stockDeductedAt: a.stockDeductedAt ?? b.stockDeductedAt,
          preparingAt: a.preparingAt ?? b.preparingAt,
          // Back to "ready" when only one of the two had been served.
          readyAt: a.readyAt ?? b.readyAt,
          fulfilledAt: status === 'served' ? (a.fulfilledAt ?? now) : null,
        },
      });
      const note = `#${String(b.number)} → #${String(a.number)}`;
      await tx.restaurantOrder.update({
        where: { id: sourceId },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelReason: note,
          mergedIntoId: id,
          // Its lines are the other bill's now: nothing is left to charge here.
          subtotal: '0',
          discount: '0',
          service: '0',
          tax: '0',
          total: '0',
          cost: null,
        },
      });
      // What had already joined the source follows it, so stock can still be found.
      await tx.restaurantOrder.updateMany({
        where: { mergedIntoId: sourceId },
        data: { mergedIntoId: id },
      });
      const history = [{ orderId: sourceId, from: b.status, to: 'cancelled' as OrderStatus }];
      if (a.status !== status) history.push({ orderId: id, from: a.status, to: status });
      await tx.restaurantOrderEvent.createMany({
        data: history.map((h) => ({
          id: generateId(),
          companyId: ctx.companyId,
          orderId: h.orderId,
          fromStatus: h.from,
          toStatus: h.to,
          actorId: ctx.userId,
          note,
        })),
      });
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_ORDER_MERGED',
        entityType: 'restaurant_order',
        entityId: id,
        oldValues: { total: money(a.total).toString(), merged_total: money(b.total).toString() },
        newValues: {
          merged_order: sourceId,
          merged_number: b.number,
          total: totals.total.toString(),
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      events.push(
        this.event('status', ctx.companyId, { ...source, status: 'cancelled' }),
        this.event('updated', ctx.companyId, { ...target, status }),
      );
      return this.load(tx, ctx, access, id, true);
    });
    for (const event of events) await this.events.publish(event);
    return result;
  }

  // -------------------------------------------------------------------------
  // Delivery: riders
  // -------------------------------------------------------------------------

  /** The riders who may take a branch's deliveries: its own, and those who cover it. */
  async riders(
    ctx: AuthContext,
    branchId: string | undefined,
  ): Promise<{ id: string; name: string; out: number }[]> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!can(access, 'delivery.manage') && !can(access, 'payments.take'))
        requireAction(access, 'delivery.manage');
      const branch = await resolveBranch(tx, access, branchId);
      const staff = await tx.restaurantStaff.findMany({
        where: {
          role: 'delivery',
          active: true,
          employee: { status: 'active', deletedAt: null },
          OR: [
            { branchId: branch },
            { employee: { branchCovers: { some: { branchId: branch } } } },
          ],
        },
        select: { employee: { select: { id: true, firstName: true, lastName: true } } },
      });
      const out = await tx.restaurantOrder.groupBy({
        by: ['riderId'],
        where: {
          status: 'ready',
          outAt: { not: null },
          riderId: { in: staff.map((s) => s.employee.id) },
        },
        _count: { _all: true },
      });
      const counts = new Map(out.map((o) => [o.riderId, o._count._all]));
      return staff
        .map((s) => ({
          id: s.employee.id,
          name: `${s.employee.firstName} ${s.employee.lastName}`.trim(),
          out: counts.get(s.employee.id) ?? 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  private async delivery(
    ctx: AuthContext,
    id: string,
    origin: RequestOrigin,
    step: (
      tx: TenantClient,
      access: RestaurantAccess,
      row: {
        id: string;
        branchId: string;
        number: number;
        type: OrderType;
        status: OrderStatus;
        waiterId: string | null;
        riderId: string | null;
        outAt: Date | null;
      },
    ) => Promise<{
      data: Prisma.RestaurantOrderUpdateInput;
      note: Prisma.InputJsonObject;
      to?: OrderStatus;
    }>,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.enabled) throw notFound();
      await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.restaurantOrder.findFirst({
        where: {
          id,
          type: 'delivery',
          ...(access.owner ? {} : { branchId: { in: [...access.branchIds] } }),
        },
        select: {
          id: true,
          branchId: true,
          number: true,
          type: true,
          status: true,
          waiterId: true,
          riderId: true,
          outAt: true,
        },
      });
      if (!row) throw notFound();
      const { data, note, to } = await step(tx, access, row);
      await tx.restaurantOrder.update({ where: { id }, data });
      if (to && to !== row.status) {
        await tx.restaurantOrderEvent.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            orderId: id,
            fromStatus: row.status,
            toStatus: to,
            actorId: ctx.userId,
          },
        });
      }
      await this.audit.record(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        action: 'RESTAURANT_DELIVERY_CHANGED',
        entityType: 'restaurant_order',
        entityId: id,
        oldValues: { status: row.status, rider_id: row.riderId },
        newValues: { number: row.number, ...note },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
      event = this.event(to ? 'status' : 'updated', ctx.companyId, {
        ...row,
        status: to ?? row.status,
      });
      return this.load(tx, ctx, access, id);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  /** Give a delivery order to a rider (while it cooks or once it is ready). */
  assignRider(
    ctx: AuthContext,
    id: string,
    riderId: string,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    return this.delivery(ctx, id, origin, async (tx, access, row) => {
      requireAction(access, 'delivery.manage');
      if (!['new', 'preparing', 'ready'].includes(row.status) || row.outAt)
        throw invalidTransition();
      const rider = await tx.restaurantStaff.findFirst({
        where: {
          employeeId: riderId,
          role: 'delivery',
          active: true,
          OR: [
            { branchId: row.branchId },
            { employee: { branchCovers: { some: { branchId: row.branchId } } } },
          ],
        },
        select: { employeeId: true },
      });
      if (!rider) throw fieldError({ rider_id: ['invalid'] });
      return { data: { rider: { connect: { id: riderId } } }, note: { rider_id: riderId } };
    });
  }

  /** The assigned rider, or someone who runs the delivery screen. */
  private riderOrManager(access: RestaurantAccess, ctx: AuthContext, riderId: string | null): void {
    if (can(access, 'delivery.manage')) return;
    if (can(access, 'delivery.ride') && riderId !== null && riderId === ctx.callerEmployeeId)
      return;
    throw new AppException(ERROR_CODES.FORBIDDEN, 403);
  }

  /** Ready, with a rider: it leaves the restaurant. */
  sendOut(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<OrderPayload> {
    return this.delivery(ctx, id, origin, async (_tx, access, row) => {
      this.riderOrManager(access, ctx, row.riderId);
      if (row.status !== 'ready' || row.outAt) throw invalidTransition();
      if (!row.riderId) throw fieldError({ rider_id: ['required'] });
      return { data: { outAt: new Date() }, note: { out: true } };
    });
  }

  /** Not delivered (nobody home): back to the restaurant, still ready. */
  bringBack(ctx: AuthContext, id: string, origin: RequestOrigin): Promise<OrderPayload> {
    return this.delivery(ctx, id, origin, async (_tx, access, row) => {
      this.riderOrManager(access, ctx, row.riderId);
      if (row.status !== 'ready' || !row.outAt) throw invalidTransition();
      return { data: { outAt: null }, note: { back: true } };
    });
  }

  /** Delivered at the door, paid cash or card; the money is handed in at a till later. */
  deliveredAtDoor(
    ctx: AuthContext,
    id: string,
    paidBy: 'cash' | 'card',
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    return this.delivery(ctx, id, origin, async (tx, access, row) => {
      this.riderOrManager(access, ctx, row.riderId);
      if (row.status !== 'ready' || !row.outAt) throw invalidTransition();
      if (paidBy === 'card') {
        const card = await tx.restaurantPaymentMethod.findFirst({
          where: { kind: 'card', active: true, onAccount: false },
          select: { id: true },
        });
        if (!card) throw fieldError({ paid_by: ['not_allowed'] });
      }
      const now = new Date();
      return {
        data: { status: 'delivered', fulfilledAt: now, paidBy, updatedAt: now },
        note: { status: 'delivered', paid_by: paidBy },
        to: 'delivered',
      };
    });
  }

  /** The order, locked until commit, if it is in the caller's branch — else 404. */
  private async lock(
    tx: TenantClient,
    access: RestaurantAccess,
    id: string,
  ): Promise<{
    id: string;
    branchId: string;
    number: number;
    type: OrderType;
    status: OrderStatus;
    waiterId: string | null;
    tableId: string | null;
    paidAt: Date | null;
    preparingAt: Date | null;
    stockDeductedAt: Date | null;
    stockRestoredAt: Date | null;
  }> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.restaurantOrder.findFirst({
      where: { id, ...(access.owner ? {} : { branchId: access.branchId ?? '' }) },
      select: {
        id: true,
        branchId: true,
        number: true,
        type: true,
        status: true,
        waiterId: true,
        tableId: true,
        paidAt: true,
        preparingAt: true,
        stockDeductedAt: true,
        stockRestoredAt: true,
      },
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * The cafe: payments sent with the order. Each method must be one the
   * company takes; together they cover the total exactly; a tip only when
   * the cafe takes tips. The money goes into the caller's open shift.
   */
  private async counterPayments(
    tx: TenantClient,
    ctx: AuthContext,
    branchId: string,
    payments: readonly { method_id: string; amount: string; tip?: string | undefined }[],
    total: Decimal,
    tipsAllowed: boolean,
  ): Promise<
    {
      shiftId: string;
      methodId: string;
      name: string;
      kind: 'cash' | 'card' | 'other';
      amount: Decimal;
      tip: Decimal;
    }[]
  > {
    const shift = await tx.restaurantShift.findFirst({
      where: { userId: ctx.userId, branchId, closedAt: null },
      select: { id: true },
    });
    if (!shift) throw new AppException(ERROR_CODES.SHIFT_REQUIRED, 409);
    const methods = await tx.restaurantPaymentMethod.findMany({
      where: { id: { in: payments.map((p) => p.method_id) }, active: true, onAccount: false },
    });
    const byId = new Map(methods.map((m) => [m.id, m]));
    const out = payments.map((p, index) => {
      const method = byId.get(p.method_id);
      if (!method) throw fieldError({ [`payments.${String(index)}.method_id`]: ['not_found'] });
      const tip = money(p.tip ?? '0');
      if (tip.isPositive() && !tipsAllowed)
        throw fieldError({ [`payments.${String(index)}.tip`]: ['not_allowed'] });
      return {
        shiftId: shift.id,
        methodId: method.id,
        name: method.name,
        kind: method.kind,
        amount: money(p.amount),
        tip,
      };
    });
    const paid = Decimal.sum(
      out.map((p) => p.amount),
      MONEY_SCALE,
    );
    if (!paid.equals(total)) throw fieldError({ payments: ['not_equal'] });
    return out;
  }

  /**
   * The cafe's bar and kitchen screens: one line made (or unmarked). The
   * order follows its lines — preparing once one is made, ready once all
   * are — and every screen of the branch hears of it.
   */
  async markMade(
    ctx: AuthContext,
    orderId: string,
    lineId: string,
    made: boolean,
    origin: RequestOrigin,
  ): Promise<OrderPayload> {
    let event: OrderEvent | null = null;
    const result = await this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      requireAction(access, 'kitchen.update');
      const row = await this.lock(tx, access, orderId);
      if (row.status !== 'new' && row.status !== 'preparing' && row.status !== 'ready')
        throw invalidTransition();
      const lines = await tx.restaurantOrderItem.findMany({
        where: { orderId },
        select: { id: true, madeAt: true },
      });
      const line = lines.find((l) => l.id === lineId);
      if (!line) throw notFound();
      const now = new Date();
      if (made !== (line.madeAt !== null)) {
        await tx.restaurantOrderItem.update({
          where: { id: lineId },
          data: made ? { madeAt: now, madeBy: ctx.userId } : { madeAt: null, madeBy: null },
        });
      }
      const next = statusAfterMade(
        row.status,
        lines.map((l) => ({ made: l.id === lineId ? made : l.madeAt !== null })),
      );
      if (next !== row.status) {
        const data: Prisma.RestaurantOrderUpdateInput = { status: next };
        if (next === 'preparing' && !row.preparingAt) data.preparingAt = now;
        if (next === 'ready') data.readyAt = now;
        if (row.status === 'ready') data.readyAt = null;
        await tx.restaurantOrder.update({ where: { id: orderId }, data });
        await tx.restaurantOrderEvent.create({
          data: {
            id: generateId(),
            companyId: ctx.companyId,
            orderId,
            fromStatus: row.status,
            toStatus: next,
            actorId: ctx.userId,
          },
        });
        await this.audit.record(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          action: 'RESTAURANT_ORDER_STATUS_CHANGED',
          entityType: 'restaurant_order',
          entityId: orderId,
          oldValues: { status: row.status },
          newValues: { status: next, line_made: lineId },
          ipAddress: origin.ipAddress,
          userAgent: origin.userAgent,
        });
      }
      event = this.event(next === row.status ? 'updated' : 'status', ctx.companyId, {
        ...row,
        status: next,
      });
      return this.load(tx, ctx, access, orderId, true);
    });
    if (event) await this.events.publish(event);
    return result;
  }

  // -------------------------------------------------------------------------
  // Stock (phase R2)
  // -------------------------------------------------------------------------

  /**
   * Take an order's ingredients out of the branch's warehouse. Locks the
   * products, then the balances (the ledger's one order), and returns the
   * unit cost each product left at — the location's average, or the
   * product's cost price where the location holds none.
   */
  private async deduct(
    tx: TenantClient,
    ctx: AuthContext,
    warehouseId: string,
    orderId: string,
    used: ReadonlyMap<string, Decimal>,
  ): Promise<Map<string, Decimal>> {
    const productIds = [...used.keys()];
    const products = await this.ledger.lockProducts(tx, productIds);
    const locked = await this.ledger.lock(
      tx,
      ctx.companyId,
      productIds.map((productId) => ({ productId, warehouseId })),
    );
    const company = await tx.company.findFirstOrThrow({ select: { allowNegativeStock: true } });
    const costs = new Map<string, Decimal>();
    const entries: LedgerEntry[] = [];
    for (const productId of productIds.sort()) {
      const product = products.get(productId);
      const balance = locked.get(`${productId}|${warehouseId}`);
      const amount = used.get(productId);
      // A product deleted since the recipe was written is skipped, not guessed at.
      if (!product || !balance || !amount) continue;
      const cost = balance.quantity.isPositive() ? balance.averageCost : product.costPrice;
      costs.set(productId, cost);
      entries.push({
        productId,
        warehouseId,
        type: 'sale',
        quantity: toQuantity(amount).negate(),
        unitCost: cost,
        referenceType: 'restaurant_order',
        referenceId: orderId,
      });
    }
    try {
      await this.ledger.post(
        tx,
        ctx.companyId,
        ctx.userId,
        locked,
        entries,
        new Date(),
        company.allowNegativeStock ? 'allow' : 'refuse',
      );
    } catch (error) {
      // The cashier needs to know which ingredient is short, not just its id.
      if (error instanceof AppException && error.appErrorCode === ERROR_CODES.STOCK_INSUFFICIENT) {
        const productId = error.fields?.product_id?.[0] ?? '';
        const product = await tx.product.findFirst({
          where: { id: productId },
          select: { nameAr: true, nameEn: true, unit: true },
        });
        throw new AppException(ERROR_CODES.STOCK_INSUFFICIENT, 422, {
          fields: {
            ...error.fields,
            ...(product
              ? {
                  product_name_ar: [product.nameAr],
                  product_name_en: [product.nameEn],
                  unit: [product.unit],
                }
              : {}),
          },
        });
      }
      throw error;
    }
    return costs;
  }

  /**
   * Put back what an order took — and what orders merged into it took — at the
   * cost it left at. Returns the number of movements.
   */
  private async restore(tx: TenantClient, ctx: AuthContext, orderId: string): Promise<number> {
    const merged = await tx.restaurantOrder.findMany({
      where: { mergedIntoId: orderId },
      select: { id: true },
    });
    const taken = await tx.stockMovement.findMany({
      where: {
        referenceType: 'restaurant_order',
        referenceId: { in: [orderId, ...merged.map((m) => m.id)] },
        type: 'sale',
      },
      select: {
        productId: true,
        warehouseId: true,
        quantity: true,
        unitCost: true,
        referenceId: true,
      },
      orderBy: { sequence: 'asc' },
    });
    if (taken.length === 0) return 0;
    await this.ledger.lockProducts(
      tx,
      taken.map((m) => m.productId),
    );
    const locked = await this.ledger.lock(
      tx,
      ctx.companyId,
      taken.map((m) => ({ productId: m.productId, warehouseId: m.warehouseId })),
    );
    await this.ledger.post(
      tx,
      ctx.companyId,
      ctx.userId,
      locked,
      taken.map(
        (m): LedgerEntry => ({
          productId: m.productId,
          warehouseId: m.warehouseId,
          type: 'return',
          quantity: toQuantity(m.quantity).abs(),
          unitCost: money(m.unitCost ?? '0'),
          referenceType: 'restaurant_order',
          referenceId: m.referenceId ?? orderId,
          reason: 'restaurant_order_cancelled',
        }),
      ),
      new Date(),
    );
    return taken.length;
  }

  private event(
    kind: OrderEvent['kind'],
    companyId: string,
    row: {
      id: string;
      branchId: string;
      number: number;
      type: OrderType;
      status: OrderStatus;
      waiterId: string | null;
    },
  ): OrderEvent {
    return {
      kind,
      company_id: companyId,
      branch_id: row.branchId,
      order_id: row.id,
      number: row.number,
      type: row.type,
      status: row.status,
      waiter_id: row.waiterId,
      at: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Live stream — which events a screen may hear
  // -------------------------------------------------------------------------

  /** The caller's access and branch for the live stream, checked once when it opens. */
  streamScope(
    ctx: AuthContext,
    branchId: string | undefined,
  ): Promise<{ branchId: string; access: RestaurantAccess }> {
    return this.tenant(ctx, async (tx) => {
      const access = await resolveAccess(tx, ctx);
      if (!access.enabled) throw notFound();
      const anyView = ['orders.view', 'kitchen.view', 'waiter.view', 'pickup'] as const;
      if (!anyView.some((action) => can(access, action))) requireAction(access, 'orders.view');
      return { branchId: await resolveBranch(tx, access, branchId), access };
    });
  }

  /** Whether this screen hears this event (it then asks the API for what it may see). */
  hears(access: RestaurantAccess, event: OrderEvent): boolean {
    if (can(access, 'orders.view') || can(access, 'kitchen.view')) return true;
    if (can(access, 'waiter.view') && event.type === 'dine_in') return true;
    if ((can(access, 'pickup') || can(access, 'deliver')) && event.type !== 'dine_in') return true;
    return false;
  }

  logStreamError(error: unknown): void {
    this.logger.warn(`Live order stream: ${(error as Error).message}`);
  }
}
