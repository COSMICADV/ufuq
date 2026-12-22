/**
 * Supermarket, phase 3: what the till, the customer pages and the e-receipt
 * job share — promotions as rules, the "On account" method, a customer's
 * balance under lock, and issuing a sale's e-receipt in its own transaction.
 */
import { generateId } from '@ufuq/db';
import type { TenantClient } from '@ufuq/db';
import type { Decimal } from '@ufuq/money';

import { balanceOf } from './customer-rules.js';
import type { PromotionKind, PromotionRule } from './customer-rules.js';
import { buildReceipt, paymentCode, toJson } from './eta-rules.js';
import { money, quantity } from './supermarket-rules.js';

// ---------------------------------------------------------------------------
// Promotions
// ---------------------------------------------------------------------------

export const PROMOTION_INCLUDE = {
  products: { select: { productId: true } },
  branches: { select: { branchId: true } },
} as const;

export interface PromotionRow {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly percent: { toString(): string } | null;
  readonly amount: { toString(): string } | null;
  readonly bundleQty: number | null;
  readonly bundlePrice: { toString(): string } | null;
  readonly buyQty: number | null;
  readonly getQty: number | null;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly days: number[];
  readonly timeFrom: string | null;
  readonly timeTo: string | null;
  readonly products: readonly { productId: string }[];
  readonly branches: readonly { branchId: string }[];
}

export function ruleOf(row: PromotionRow): PromotionRule {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as PromotionKind,
    percent: row.percent ? money(row.percent) : null,
    amount: row.amount ? money(row.amount) : null,
    bundleQty: row.bundleQty,
    bundlePrice: row.bundlePrice ? money(row.bundlePrice) : null,
    buyQty: row.buyQty,
    getQty: row.getQty,
    productIds: new Set(row.products.map((p) => p.productId)),
    branchIds: new Set(row.branches.map((b) => b.branchId)),
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    days: row.days,
    timeFrom: row.timeFrom,
    timeTo: row.timeTo,
  };
}

/** Promotions not ended by `from`, for a branch (or every branch when null). */
export async function loadPromotions(
  tx: TenantClient,
  branchId: string | null,
  from: Date,
): Promise<PromotionRow[]> {
  const rows = await tx.storePromotion.findMany({
    where: { endedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: from } }] },
    orderBy: { createdAt: 'asc' },
    include: PROMOTION_INCLUDE,
  });
  return branchId
    ? rows.filter((r) => r.branches.length === 0 || r.branches.some((b) => b.branchId === branchId))
    : rows;
}

// ---------------------------------------------------------------------------
// Credit
// ---------------------------------------------------------------------------

/** The company's "On account" method, made the first time it is needed. */
export async function ensureAccountMethod(tx: TenantClient, companyId: string): Promise<string> {
  const found = await tx.restaurantPaymentMethod.findFirst({
    where: { onAccount: true },
    select: { id: true, active: true },
  });
  if (found) {
    if (!found.active)
      await tx.restaurantPaymentMethod.update({ where: { id: found.id }, data: { active: true } });
    return found.id;
  }
  const id = generateId();
  await tx.restaurantPaymentMethod.create({
    data: { id, companyId, name: 'On account', kind: 'other', onAccount: true, sortOrder: 90 },
  });
  return id;
}

/** A customer's balance, read under the customer's row lock (the ledger's one order). */
export async function lockedBalance(
  tx: TenantClient,
  customerId: string,
): Promise<{ balance: Decimal; creditLimit: Decimal; name: string } | null> {
  const rows = await tx.$queryRaw<
    { id: string; name: string; credit_limit: { toString(): string } }[]
  >`SELECT id, name, credit_limit FROM store_customers WHERE id = ${customerId}::uuid AND archived_at IS NULL FOR UPDATE`;
  const row = rows[0];
  if (!row) return null;
  const entries = await tx.storeCustomerEntry.findMany({
    where: { customerId },
    select: { amount: true },
  });
  return { balance: balanceOf(entries), creditLimit: money(row.credit_limit), name: row.name };
}

// ---------------------------------------------------------------------------
// E-receipts
// ---------------------------------------------------------------------------

/**
 * Issue the e-receipt of a sale or a return (or, for a void, a return of the
 * whole sale): build it, chain it to the branch's POS and queue it. Does
 * nothing unless e-receipts are on and the branch's POS is registered. The
 * caller holds the branch's row lock, so the chain cannot fork.
 */
export async function issueEtaReceipt(
  tx: TenantClient,
  companyId: string,
  saleId: string,
  mode: 'sale' | 'return' | 'void',
): Promise<void> {
  const settings = await tx.etaSettings.findUnique({ where: { companyId } });
  if (!settings?.enabled || !settings.rin || !settings.tradeName || !settings.activityCode) return;
  const sale = await tx.storeSale.findUniqueOrThrow({
    where: { id: saleId },
    include: {
      lines: {
        orderBy: { sortOrder: 'asc' },
        include: {
          product: { select: { sku: true, soldByWeight: true, etaItemCode: true } },
          promotion: { select: { name: true } },
        },
      },
      payments: { select: { methodKind: true, amount: true } },
      customer: { select: { phone: true } },
    },
  });
  const pos = await tx.etaPos.findUnique({ where: { branchId: sale.branchId } });
  if (!pos) return;
  const type = mode === 'sale' ? 's' : 'r';
  // A return names the sale receipt it returns; a sale never reported cannot be returned to it.
  let referenceUuid: string | null = null;
  if (type === 'r') {
    const originalId = mode === 'void' ? saleId : sale.originalSaleId;
    if (!originalId) return;
    const original = await tx.etaReceipt.findFirst({
      where: { saleId: originalId, receiptType: 's' },
      select: { uuid: true },
    });
    if (!original) return;
    referenceUuid = original.uuid;
  }
  const lines = sale.lines.map((l) => {
    const itemCode = l.product.etaItemCode ?? settings.defaultItemCode ?? l.product.sku;
    return {
      internalCode: l.product.sku,
      description: l.nameEn || l.nameAr,
      itemType: settings.itemType,
      itemCode,
      weighed: l.product.soldByWeight,
      quantity: quantity(l.quantity),
      unitPrice: money(l.unitPrice),
      discount: money(l.discount),
      discountName: l.promotion?.name ?? null,
    };
  });
  // Phase 4: an online order's delivery fee is a service line of its own.
  if (money(sale.deliveryFee).isPositive() && type === 's') {
    lines.push({
      internalCode: 'DELIVERY',
      description: 'Delivery',
      itemType: settings.itemType,
      itemCode: settings.defaultItemCode ?? 'DELIVERY',
      weighed: false,
      quantity: quantity('1'),
      unitPrice: money(sale.deliveryFee),
      discount: money('0'),
      discountName: null,
    });
  }
  if (lines.length === 0) return;
  const paid = sale.payments.map((p) => ({ kind: p.methodKind, amount: money(p.amount).abs() }));
  const { document, uuid } = buildReceipt({
    type,
    issuedAt: mode === 'void' ? new Date() : (sale.soldAt ?? sale.createdAt),
    receiptNumber: mode === 'void' ? `${String(sale.number)}-V` : String(sale.number),
    previousUuid: pos.lastUuid,
    referenceUuid,
    seller: {
      rin: settings.rin,
      tradeName: settings.tradeName,
      branchCode: pos.branchCode,
      governate: pos.governate,
      regionCity: pos.regionCity,
      street: pos.street,
      buildingNumber: pos.buildingNumber,
      deviceSerial: pos.deviceSerial,
      activityCode: settings.activityCode,
    },
    buyerMobile: sale.customer?.phone ?? null,
    vatRate: money(sale.taxRate),
    lines,
    paymentMethod: paymentCode(paid),
  });
  await tx.etaReceipt.create({
    data: {
      id: generateId(),
      companyId,
      saleId,
      branchId: sale.branchId,
      receiptType: type,
      receiptNumber: mode === 'void' ? `${String(sale.number)}-V` : String(sale.number),
      uuid,
      previousUuid: pos.lastUuid,
      referenceUuid,
      document: toJson(document),
    },
  });
  await tx.etaPos.update({ where: { branchId: sale.branchId }, data: { lastUuid: uuid } });
}
