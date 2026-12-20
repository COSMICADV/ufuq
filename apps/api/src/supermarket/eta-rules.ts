/**
 * E-receipts for the Egyptian Tax Authority (eReceipt v1.2), with no
 * database or network in them.
 *
 * A receipt is built as an ordered tree whose numbers keep their exact text,
 * so the JSON sent and the serialization hashed for its UUID agree to the
 * character. The UUID is the SHA-256 (hex) of the serialization of the
 * document with an empty `uuid`, per the tax authority's serialization
 * approach: every property name upper-cased and quoted, every simple value
 * quoted as written, an array's name written once before it and again before
 * each element, nested objects expanded in place. Each receipt names the
 * previous receipt of the same POS, so they form a chain.
 *
 * Shelf prices include VAT, so a line's net price is its price ÷ (1 + rate).
 */
import { createHash } from 'node:crypto';

import { Decimal } from '@ufuq/money';

// ---------------------------------------------------------------------------
// The document tree
// ---------------------------------------------------------------------------

/** A number written exactly as given (no float ever touches it). */
export class Num {
  constructor(readonly text: string) {}
}
export type Node = string | Num | Node[] | { readonly [key: string]: Node };

function isObject(node: Node): node is { readonly [key: string]: Node } {
  return typeof node === 'object' && !(node instanceof Num) && !Array.isArray(node);
}

/** JSON text, numbers as written, keys in the order built. */
export function toJson(node: Node): string {
  if (node instanceof Num) return node.text;
  if (typeof node === 'string') return JSON.stringify(node);
  if (Array.isArray(node)) return `[${node.map(toJson).join(',')}]`;
  return `{${Object.entries(node)
    .map(([k, v]) => `${JSON.stringify(k)}:${toJson(v)}`)
    .join(',')}}`;
}

/** The tax authority's serialization of a document. */
export function serialize(node: Node): string {
  if (node instanceof Num) return `"${node.text}"`;
  if (typeof node === 'string') return `"${node}"`;
  if (Array.isArray(node)) return node.map(serialize).join('');
  let out = '';
  for (const [key, value] of Object.entries(node)) {
    const name = `"${key.toUpperCase()}"`;
    if (Array.isArray(value)) {
      out += name;
      for (const element of value) out += name + serialize(element);
    } else {
      out += name + serialize(value);
    }
  }
  return out;
}

/** The receipt's UUID: SHA-256 of its serialization with an empty uuid. */
export function receiptUuid(document: { readonly [key: string]: Node }): string {
  const header = document.header;
  if (!header || !isObject(header)) throw new Error('A receipt needs a header.');
  const blank = { ...document, header: { ...header, uuid: '' } };
  return createHash('sha256').update(serialize(blank), 'utf8').digest('hex');
}

/** Text the tax authority accepts: no double quotes (they would change the serialization). */
function clean(text: string, max: number): string {
  return text.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// ---------------------------------------------------------------------------
// Building a receipt
// ---------------------------------------------------------------------------

const SCALE = 5;

function n(value: Decimal): Num {
  return new Num(value.rescale(SCALE, 'nearest').toString());
}

export interface EtaSeller {
  readonly rin: string;
  readonly tradeName: string;
  readonly branchCode: string;
  readonly governate: string;
  readonly regionCity: string;
  readonly street: string;
  readonly buildingNumber: string;
  readonly deviceSerial: string;
  readonly activityCode: string;
}

export interface EtaLine {
  readonly internalCode: string;
  readonly description: string;
  readonly itemType: string;
  readonly itemCode: string;
  readonly weighed: boolean;
  readonly quantity: Decimal;
  /** The shelf price of one unit, VAT included. */
  readonly unitPrice: Decimal;
  /** Taken off by a promotion, VAT included. */
  readonly discount: Decimal;
  readonly discountName: string | null;
}

export interface EtaReceiptInput {
  readonly type: 's' | 'r';
  readonly issuedAt: Date;
  readonly receiptNumber: string;
  readonly previousUuid: string;
  /** A return: the UUID of the sale receipt it returns. */
  readonly referenceUuid: string | null;
  readonly seller: EtaSeller;
  readonly buyerMobile: string | null;
  /** Percentage, e.g. 14.00. */
  readonly vatRate: Decimal;
  readonly lines: readonly EtaLine[];
  /** C cash, V card, O other — the way most of the money was paid. */
  readonly paymentMethod: 'C' | 'V' | 'O';
}

/** The receipt document (v1.2), with its UUID worked out and set. */
export function buildReceipt(input: EtaReceiptInput): {
  document: { readonly [key: string]: Node };
  uuid: string;
} {
  const rate = input.vatRate.rescale(2);
  const hundred = Decimal.parse('100', 2);
  const factor = hundred.add(rate).rescale(8);
  const net = (gross: Decimal): Decimal =>
    gross.rescale(8).multiply(hundred, 'none').divide(factor, 'nearest').rescale(SCALE, 'nearest');
  const zero = Decimal.zero(SCALE);
  let totalSales = zero;
  let totalDiscount = zero;
  let netAmount = zero;
  let taxTotal = zero;
  let totalAmount = zero;
  const items: Node[] = input.lines.map((line) => {
    const unitNet = net(line.unitPrice);
    const quantity = line.quantity.rescale(SCALE);
    const totalSale = unitNet.rescale(8).multiply(quantity, 'none').rescale(SCALE, 'nearest');
    const discountNet = net(line.discount);
    const netSale = totalSale.subtract(discountNet);
    const tax = netSale
      .rescale(8)
      .multiply(rate, 'none')
      .divide(hundred, 'nearest')
      .rescale(SCALE, 'nearest');
    const total = netSale.add(tax);
    totalSales = totalSales.add(totalSale);
    totalDiscount = totalDiscount.add(discountNet);
    netAmount = netAmount.add(netSale);
    taxTotal = taxTotal.add(tax);
    totalAmount = totalAmount.add(total);
    return {
      internalCode: clean(line.internalCode, 50),
      description: clean(line.description, 500),
      itemType: line.itemType,
      itemCode: clean(line.itemCode, 100),
      unitType: line.weighed ? 'KGM' : 'EA',
      quantity: n(quantity),
      unitPrice: n(unitNet),
      netSale: n(netSale),
      totalSale: n(totalSale),
      total: n(total),
      ...(discountNet.isPositive()
        ? {
            commercialDiscountData: [
              {
                amount: n(discountNet),
                description: clean(line.discountName ?? 'Promotion', 50) || 'Promotion',
              },
            ],
          }
        : {}),
      taxableItems: [{ taxType: 'T1', amount: n(tax), subType: 'V009', rate: n(rate) }],
    };
  });
  const issued = `${input.issuedAt.toISOString().slice(0, 19)}Z`;
  const document: { [key: string]: Node } = {
    header: {
      dateTimeIssued: issued,
      receiptNumber: clean(input.receiptNumber, 50),
      uuid: '',
      previousUUID: input.previousUuid,
      ...(input.referenceUuid ? { referenceUUID: input.referenceUuid } : {}),
      currency: 'EGP',
    },
    documentType: { receiptType: input.type, typeVersion: '1.2' },
    seller: {
      rin: clean(input.seller.rin, 30),
      companyTradeName: clean(input.seller.tradeName, 200),
      branchCode: clean(input.seller.branchCode, 50),
      branchAddress: {
        country: 'EG',
        governate: clean(input.seller.governate, 100),
        regionCity: clean(input.seller.regionCity, 100),
        street: clean(input.seller.street, 200),
        buildingNumber: clean(input.seller.buildingNumber, 100),
      },
      deviceSerialNumber: clean(input.seller.deviceSerial, 100),
      activityCode: clean(input.seller.activityCode, 10),
    },
    buyer: {
      type: 'P',
      ...(input.buyerMobile ? { mobileNumber: clean(input.buyerMobile, 30) } : {}),
    },
    itemData: items,
    totalSales: n(totalSales),
    ...(totalDiscount.isPositive() ? { totalCommercialDiscount: n(totalDiscount) } : {}),
    netAmount: n(netAmount),
    feesAmount: n(zero),
    totalAmount: n(totalAmount),
    taxTotals: [{ taxType: 'T1', amount: n(taxTotal) }],
    paymentMethod: input.paymentMethod,
    adjustment: n(zero),
  };
  const uuid = receiptUuid(document);
  const header = document.header as { [key: string]: Node };
  document.header = { ...header, uuid };
  return { document, uuid };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export const ETA_HOSTS = {
  preprod: {
    identity: 'https://id.preprod.eta.gov.eg',
    api: 'https://api.preprod.invoicing.eta.gov.eg',
  },
  production: { identity: 'https://id.eta.gov.eg', api: 'https://api.invoicing.eta.gov.eg' },
} as const;

export const ETA_MAX_ATTEMPTS = 10;

/** When to try again after a failed attempt: 1, 2, 4 … minutes, at most an hour. */
export function nextAttempt(attempts: number, now: Date): Date {
  const minutes = Math.min(60, 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + minutes * 60_000);
}

/** The payment method code from the money taken, by kind. */
export function paymentCode(paid: readonly { kind: string; amount: Decimal }[]): 'C' | 'V' | 'O' {
  const by = new Map<string, Decimal>();
  for (const p of paid) by.set(p.kind, (by.get(p.kind) ?? Decimal.zero(2)).add(p.amount));
  let best: { kind: string; amount: Decimal } | null = null;
  for (const [kind, amount] of by)
    if (best === null || amount.compare(best.amount) > 0) best = { kind, amount };
  if (best?.kind === 'cash') return 'C';
  if (best?.kind === 'card') return 'V';
  return 'O';
}
