/**
 * E-receipts to the Egyptian Tax Authority for restaurant orders. The
 * document, its UUID chain and the sender are the store till's
 * (`supermarket/eta-rules.ts`, `eta.service.ts`); this file only turns an
 * order into the receipt's lines.
 *
 *   - A sale receipt is issued once, when payments first cover the order.
 *   - A return receipt is issued once, when everything paid was given back.
 *     A partial refund is an amount, not dishes, so it has no return receipt
 *     of its own: the accountant settles it with the tax authority.
 *   - Service is a line of its own, like delivery; the order's discount is
 *     shared over the dishes in proportion to their price.
 */

import { generateId } from '@ufuq/db';
import type { TenantClient } from '@ufuq/db';
import { Decimal } from '@ufuq/money';

import { buildReceipt, paymentCode, toJson } from '../supermarket/eta-rules.js';
import type { EtaLine } from '../supermarket/eta-rules.js';

import { allocate } from './payment-rules.js';
import { money } from './restaurant-rules.js';

export interface ReceiptOrder {
  readonly lines: readonly {
    readonly name: string;
    readonly code: string;
    readonly quantity: number;
    readonly unitPrice: Decimal;
    readonly lineTotal: Decimal;
  }[];
  readonly discount: Decimal;
  readonly discountName: string | null;
  readonly service: Decimal;
  readonly deliveryFee: Decimal;
  readonly tax: Decimal;
  readonly total: Decimal;
  readonly taxRate: Decimal;
  readonly itemType: string;
  /** The code for service and delivery, which are not on the menu. */
  readonly defaultCode: string;
}

/** Whether the order's menu prices already had VAT inside them, read from its own totals. */
function pricesHadTax(order: ReceiptOrder): boolean {
  const beforeTax = Decimal.sum(
    order.lines.map((l) => l.lineTotal),
    2,
  )
    .subtract(order.discount)
    .add(order.service)
    .add(order.deliveryFee);
  return order.tax.isPositive() && order.total.equals(beforeTax);
}

/** The receipt's lines; the receipt wants every price with VAT inside it. */
export function receiptLines(order: ReceiptOrder): EtaLine[] {
  const hadTax = pricesHadTax(order);
  const hundred = Decimal.parse('100', 2);
  const withTax = (value: Decimal): Decimal =>
    hadTax
      ? value
      : value.rescale(6).multiply(hundred.add(order.taxRate), 'none').divideByInteger(100, 'none');
  const discounts = allocate(
    order.discount,
    order.lines.map((l) => l.lineTotal),
  );
  const extra = (internalCode: string, description: string, unitPrice: Decimal): EtaLine => ({
    internalCode,
    description,
    itemType: order.itemType,
    itemCode: order.defaultCode,
    weighed: false,
    quantity: Decimal.parse('1', 3),
    unitPrice,
    discount: money('0'),
    discountName: null,
  });
  return [
    // A free line (a zero price) sells nothing, so it is not on the receipt.
    ...order.lines.flatMap((l, index): EtaLine[] =>
      l.unitPrice.isPositive()
        ? [
            {
              internalCode: l.code,
              description: l.name,
              itemType: order.itemType,
              itemCode: l.code,
              weighed: false,
              quantity: Decimal.fromInteger(l.quantity, 3),
              unitPrice: withTax(l.unitPrice),
              discount: withTax(discounts[index] ?? money('0')),
              discountName: order.discountName,
            },
          ]
        : [],
    ),
    ...(order.service.isPositive() ? [extra('SERVICE', 'Service', withTax(order.service))] : []),
    // The delivery fee is what the customer pays, VAT included, as at the store till.
    ...(order.deliveryFee.isPositive() ? [extra('DELIVERY', 'Delivery', order.deliveryFee)] : []),
  ];
}

/**
 * Issue an order's receipt: build it, chain it to the branch's POS and queue
 * it. Does nothing unless e-receipts are on, the branch's POS is registered
 * and this receipt was not issued before.
 */
export async function issueOrderReceipt(
  tx: TenantClient,
  companyId: string,
  orderId: string,
  mode: 'sale' | 'return',
): Promise<void> {
  const settings = await tx.etaSettings.findUnique({ where: { companyId } });
  if (!settings?.enabled || !settings.rin || !settings.tradeName || !settings.activityCode) return;
  const order = await tx.restaurantOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      items: {
        // A combo's parts have no price of their own.
        where: { comboOf: null },
        orderBy: { sortOrder: 'asc' },
        include: { menuItem: { select: { etaItemCode: true } } },
      },
      payments: { select: { methodKind: true, amount: true } },
      customer: { select: { phone: true } },
      etaReceipts: { select: { receiptType: true, uuid: true } },
    },
  });
  const type = mode === 'sale' ? 's' : 'r';
  if (order.etaReceipts.some((r) => r.receiptType === type)) return;
  if (!money(order.total).isPositive()) return;
  // A return names the sale it returns; one never reported cannot be returned.
  const sale = order.etaReceipts.find((r) => r.receiptType === 's');
  if (mode === 'return' && !sale) return;
  // Two tills of one branch issuing at once would fork the chain: one waits here.
  await tx.$executeRaw`SELECT 1 FROM eta_pos WHERE branch_id = ${order.branchId}::uuid FOR UPDATE`;
  const pos = await tx.etaPos.findUnique({ where: { branchId: order.branchId } });
  if (!pos) return;
  const defaultCode = settings.defaultItemCode ?? 'MENU';
  const lines = receiptLines({
    lines: order.items.map((l) => ({
      name: [l.name, l.sizeName].filter(Boolean).join(' '),
      code: l.menuItem?.etaItemCode ?? defaultCode,
      quantity: l.quantity,
      unitPrice: money(l.unitPrice),
      lineTotal: money(l.lineTotal),
    })),
    discount: money(order.discount),
    discountName: order.discountReason,
    service: money(order.service),
    deliveryFee: money(order.deliveryFee),
    tax: money(order.tax),
    total: money(order.total),
    taxRate: money(order.taxRate),
    itemType: settings.itemType,
    defaultCode,
  });
  if (lines.length === 0) return;
  const number = mode === 'sale' ? String(order.number) : `${String(order.number)}-R`;
  const { document, uuid } = buildReceipt({
    type,
    issuedAt: new Date(),
    receiptNumber: number,
    previousUuid: pos.lastUuid,
    referenceUuid: mode === 'return' && sale ? sale.uuid : null,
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
    buyerMobile: order.customer?.phone ?? null,
    vatRate: money(order.taxRate),
    lines,
    paymentMethod: paymentCode(
      order.payments
        .map((p) => ({ kind: p.methodKind, amount: money(p.amount) }))
        .filter((p) => p.amount.isPositive()),
    ),
  });
  await tx.etaReceipt.create({
    data: {
      id: generateId(),
      companyId,
      orderId,
      branchId: order.branchId,
      receiptType: type,
      receiptNumber: number,
      uuid,
      previousUuid: pos.lastUuid,
      referenceUuid: mode === 'return' && sale ? sale.uuid : null,
      document: toJson(document),
    },
  });
  await tx.etaPos.update({ where: { branchId: order.branchId }, data: { lastUuid: uuid } });
}
