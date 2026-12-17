/**
 * 1to1OS Business — Supermarket: the shapes the /supermarket API returns,
 * the calls the till makes, and the pure helpers behind the till's screen —
 * finding what was scanned and previewing the basket. Money is handled in
 * minor units (piastres) as bigint and quantities in thousandths, never as
 * a float; the server prices every sale again and is the authority.
 *
 * Branches, the team, payment methods and reasons are the restaurant's
 * shared sales base: their calls live in `./restaurant`.
 */

import type { Locale } from '@ufuq/i18n';

import { ApiError, fetchOne } from './api-client';
import type { PaymentKind } from './restaurant';

export type SupermarketRole = 'cashier' | 'supervisor' | 'branch_manager' | 'buyer';
export type SupermarketAction =
  | 'sell'
  | 'sales.view_own'
  | 'sales.view_branch'
  | 'approve'
  | 'void'
  | 'return'
  | 'cash.move'
  | 'buy.view'
  | 'buy.create'
  | 'buy.approve'
  | 'receive';

export interface TillBranch {
  readonly id: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly tax_rate: string;
  readonly warehouse_id: string | null;
}

export interface Approver {
  readonly user_id: string;
  readonly name: string;
  /** Null for the owner, who approves at any branch. */
  readonly branch_id: string | null;
}

export interface SupermarketMe {
  readonly enabled: boolean;
  readonly owner: boolean;
  readonly role: SupermarketRole | null;
  readonly user_id: string;
  readonly branch: TillBranch | null;
  readonly branches: readonly TillBranch[];
  readonly actions: readonly SupermarketAction[];
  readonly currency: string;
  readonly time_zone: string;
  readonly has_pin: boolean;
  readonly methods: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: PaymentKind;
  }[];
  readonly refund_reasons: readonly { readonly id: string; readonly name: string }[];
  readonly approvers: readonly Approver[];
}

export interface CatalogueProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  readonly price: string;
  readonly sold_by_weight: boolean;
  readonly order_direct: boolean;
  readonly barcodes: readonly { readonly code: string; readonly pack_quantity: string }[];
}

export interface SaleLine {
  readonly id: string;
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly barcode: string | null;
  readonly quantity: string;
  readonly list_price: string;
  readonly unit_price: string;
  readonly line_total: string;
  readonly returned_quantity: string;
  readonly restock: boolean | null;
}

export interface Sale {
  readonly id: string;
  readonly number: number;
  readonly kind: 'sale' | 'return';
  readonly status: 'completed' | 'voided';
  readonly branch: { readonly id: string; readonly name: string };
  readonly shift_id: string;
  readonly cashier: { readonly id: string; readonly name: string };
  readonly created_at: string;
  readonly subtotal: string;
  readonly total: string;
  readonly tax_rate: string;
  readonly tax_included: string;
  readonly price_changed: boolean;
  readonly approved_by: string | null;
  readonly reason: string | null;
  readonly original: { readonly id: string; readonly number: number } | null;
  readonly voided_at: string | null;
  readonly void_reason: string | null;
  readonly lines: readonly SaleLine[];
  readonly payments: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly amount: string;
    readonly tendered: string | null;
  }[];
  readonly change: string;
  readonly returns: readonly {
    readonly id: string;
    readonly number: number;
    readonly total: string;
  }[];
}

export interface TillShift {
  readonly id: string;
  readonly branch: { readonly id: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
  readonly opened_at: string;
  readonly opening_cash: string;
  readonly closed_at: string | null;
  readonly expected_cash: string;
  readonly counted_cash: string | null;
  readonly difference: string | null;
  readonly close_note: string | null;
  readonly close_approved_by: string | null;
  readonly totals: {
    readonly payments: string;
    readonly refunds: string;
    readonly net: string;
    readonly orders: number;
    readonly cash_moved: string;
  };
  readonly by_method: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly paid: string;
    readonly refunded: string;
    readonly net: string;
  }[];
  readonly cash_movements: readonly {
    readonly amount: string;
    readonly reason: string;
    readonly at: string;
    readonly by: string;
  }[];
  readonly sales: {
    readonly count: number;
    readonly total: string;
    readonly returns: number;
    readonly returned: string;
    readonly voided: number;
    readonly price_changes: number;
  };
}

export interface StoreDay {
  readonly branch: { readonly id: string; readonly name: string };
  readonly date: string;
  readonly all_closed: boolean;
  readonly shifts: readonly TillShift[];
  readonly totals: {
    readonly sales: number;
    readonly sold: string;
    readonly returns: number;
    readonly returned: string;
    readonly voided: number;
    readonly net: string;
    readonly tax_included: string;
    readonly cash_difference: string;
  };
  readonly by_method: readonly {
    readonly method_id: string;
    readonly name: string;
    readonly kind: PaymentKind;
    readonly net: string;
  }[];
}

export interface Approval {
  readonly user_id: string;
  readonly pin: string;
}

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

// --- Calls ------------------------------------------------------------------------

export function loadSupermarketMe(locale: Locale, signal?: AbortSignal): Promise<SupermarketMe> {
  return fetchOne<SupermarketMe>('/supermarket/me', opts(locale, signal));
}

export function setPin(
  locale: Locale,
  body: { readonly pin: string; readonly password: string },
): Promise<{ has_pin: true }> {
  return fetchOne<{ has_pin: true }>('/supermarket/me/pin', { locale, method: 'PUT', body });
}

export function loadCatalogue(locale: Locale, signal?: AbortSignal): Promise<CatalogueProduct[]> {
  return fetchOne<CatalogueProduct[]>('/supermarket/catalogue', opts(locale, signal));
}

export function loadStoreProducts(
  locale: Locale,
  signal?: AbortSignal,
): Promise<CatalogueProduct[]> {
  return fetchOne<CatalogueProduct[]>('/supermarket/products', opts(locale, signal));
}

export function saveStoreProduct(
  locale: Locale,
  id: string,
  body: {
    readonly sold_by_weight?: boolean;
    readonly order_direct?: boolean;
    readonly barcodes?: readonly { readonly code: string; readonly pack_quantity: string }[];
  },
): Promise<CatalogueProduct> {
  return fetchOne<CatalogueProduct>(`/supermarket/products/${id}`, {
    locale,
    method: 'PATCH',
    body,
  });
}

export function loadTill(locale: Locale, signal?: AbortSignal): Promise<TillShift | null> {
  return fetchOne<TillShift | null>('/supermarket/shifts/current', opts(locale, signal));
}

export function openTill(
  locale: Locale,
  body: { readonly branch_id?: string; readonly opening_cash: string },
): Promise<TillShift> {
  return fetchOne<TillShift>('/supermarket/shifts', { locale, method: 'POST', body });
}

export function closeTill(
  locale: Locale,
  id: string,
  body: {
    readonly counted_cash: string;
    readonly note?: string | null;
    readonly approval?: Approval;
  },
): Promise<TillShift> {
  return fetchOne<TillShift>(`/supermarket/shifts/${id}/close`, { locale, method: 'POST', body });
}

export function moveCash(
  locale: Locale,
  id: string,
  body: { readonly amount: string; readonly reason: string },
): Promise<TillShift> {
  return fetchOne<TillShift>(`/supermarket/shifts/${id}/cash`, { locale, method: 'POST', body });
}

export function loadTills(
  locale: Locale,
  query: { readonly branch_id?: string; readonly date?: string },
  signal?: AbortSignal,
): Promise<TillShift[]> {
  return fetchOne<TillShift[]>('/supermarket/shifts', {
    ...opts(locale, signal),
    query: { ...query },
  });
}

export function loadStoreDay(
  locale: Locale,
  query: { readonly branch_id?: string; readonly date: string },
  signal?: AbortSignal,
): Promise<StoreDay> {
  return fetchOne<StoreDay>('/supermarket/day', { ...opts(locale, signal), query: { ...query } });
}

export interface SaleInput {
  readonly client_key: string;
  readonly lines: readonly {
    readonly product_id: string;
    readonly quantity: string;
    readonly barcode?: string;
    readonly unit_price?: string;
  }[];
  readonly payments: readonly {
    readonly method_id: string;
    readonly amount: string;
    readonly tendered?: string;
  }[];
  readonly approval?: Approval;
}

export function createSale(locale: Locale, body: SaleInput): Promise<Sale> {
  return fetchOne<Sale>('/supermarket/sales', { locale, method: 'POST', body });
}

export function loadSales(
  locale: Locale,
  query: {
    readonly branch_id?: string;
    readonly shift_id?: string;
    readonly number?: string;
    readonly date?: string;
  },
  signal?: AbortSignal,
): Promise<Sale[]> {
  return fetchOne<Sale[]>('/supermarket/sales', { ...opts(locale, signal), query: { ...query } });
}

export function loadSale(locale: Locale, id: string, signal?: AbortSignal): Promise<Sale> {
  return fetchOne<Sale>(`/supermarket/sales/${id}`, opts(locale, signal));
}

export function voidSale(
  locale: Locale,
  id: string,
  body: {
    readonly reason_id?: string;
    readonly note?: string | null;
    readonly approval?: Approval;
  },
): Promise<Sale> {
  return fetchOne<Sale>(`/supermarket/sales/${id}/void`, { locale, method: 'POST', body });
}

export function returnSale(
  locale: Locale,
  id: string,
  body: {
    readonly client_key: string;
    readonly lines: readonly {
      readonly line_id: string;
      readonly quantity: string;
      readonly restock: boolean;
    }[];
    readonly refunds: readonly { readonly method_id: string; readonly amount: string }[];
    readonly reason_id?: string;
    readonly note?: string | null;
    readonly approval?: Approval;
  },
): Promise<Sale> {
  return fetchOne<Sale>(`/supermarket/sales/${id}/returns`, { locale, method: 'POST', body });
}

// --- Errors -----------------------------------------------------------------------

/**
 * The catalogue key (`supermarket.problem.*`) for what went wrong, so the
 * till can say it in words: the field issues the till raises on purpose,
 * then the error codes it expects, then a general failure.
 */
export function problemKey(error: unknown): string {
  if (!(error instanceof ApiError)) return 'supermarket.problem.failed';
  const issue = (field: string): string | undefined => error.fields[field]?.[0];
  if (error.code === 'STOCK_INSUFFICIENT') return 'supermarket.problem.stock';
  if (error.code === 'SHIFT_REQUIRED') return 'supermarket.problem.no_till';
  if (error.code === 'SHIFT_ALREADY_OPEN') return 'supermarket.problem.till_open';
  if (error.code === 'INVALID_STATUS_TRANSITION') return 'supermarket.problem.state';
  if (error.code === 'FORBIDDEN') return 'supermarket.problem.forbidden';
  const approval = issue('approval');
  if (approval === 'required') return 'supermarket.problem.approval_required';
  if (approval === 'invalid') return 'supermarket.problem.approval_invalid';
  if (approval === 'locked') return 'supermarket.problem.approval_locked';
  if (issue('branch') === 'warehouse_required') return 'supermarket.problem.no_warehouse';
  if (issue('payments') === 'not_equal') return 'supermarket.problem.not_equal';
  if (issue('refunds') === 'not_equal') return 'supermarket.problem.refund_not_equal';
  if (issue('note') === 'required') return 'supermarket.problem.note_required';
  if (issue('password') === 'invalid') return 'supermarket.problem.password';
  if (issue('barcodes') === 'already_taken') return 'supermarket.problem.barcode_taken';
  if (issue('barcodes') === 'duplicate') return 'supermarket.problem.barcode_duplicate';
  for (const [field, issues] of Object.entries(error.fields)) {
    if (field.endsWith('.quantity') && issues[0] === 'whole') return 'supermarket.problem.whole';
    if (field.endsWith('.quantity') && issues[0] === 'too_large')
      return 'supermarket.problem.return_too_many';
    if (field.endsWith('.amount') && issues[0] === 'too_large')
      return field.startsWith('refunds')
        ? 'supermarket.problem.refund_too_large'
        : 'supermarket.problem.cash_too_large';
    if (field.endsWith('.tendered')) return 'supermarket.problem.tendered';
    if (field.endsWith('.product_id')) return 'supermarket.problem.product_gone';
  }
  if (issue('amount') === 'too_large') return 'supermarket.problem.cash_too_large';
  return 'supermarket.problem.failed';
}

/** The product named in a stock error, in the reader's language. */
export function shortProduct(error: unknown, locale: Locale): string | null {
  if (!(error instanceof ApiError) || error.code !== 'STOCK_INSUFFICIENT') return null;
  const name = error.fields[locale === 'ar' ? 'product_name_ar' : 'product_name_en']?.[0];
  return name ?? null;
}

// --- Amounts (minor units and thousandths, never floats) -----------------------------

const MONEY = /^\d{1,13}(\.\d{1,2})?$/;
const QUANTITY = /^\d{1,9}(\.\d{1,3})?$/;

export function isMoneyText(value: string): boolean {
  return MONEY.test(value.trim());
}

export function isQuantityText(value: string): boolean {
  return QUANTITY.test(value.trim());
}

/** "12.5" → 1250n; anything else 0n. */
export function minor(value: string): bigint {
  const t = value.trim().replace(/^-/, '');
  if (!MONEY.test(t)) return 0n;
  const [w = '0', f = ''] = t.split('.');
  const v = BigInt(w) * 100n + BigInt(f.padEnd(2, '0'));
  return value.trim().startsWith('-') ? -v : v;
}

/** 1250n → "12.50" */
export function fromMinor(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** "1.235" → 1235n (thousandths); anything else 0n. */
export function milli(value: string): bigint {
  const t = value.trim();
  if (!QUANTITY.test(t)) return 0n;
  const [w = '0', f = ''] = t.split('.');
  return BigInt(w) * 1000n + BigInt(f.padEnd(3, '0'));
}

/** 1235n → "1.235", 2000n → "2" */
export function fromMilli(value: bigint): string {
  const whole = (value / 1000n).toString();
  const frac = (value % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** quantity × unit price, rounded once to the piastre (half away from zero), as the server does. */
export function lineMinor(quantityMilli: bigint, priceMinor: bigint): bigint {
  const product = quantityMilli * priceMinor;
  const q = product / 1000n;
  return (product % 1000n) * 2n >= 1000n ? q + 1n : q;
}

/** The VAT inside a VAT-inclusive total. */
export function vatMinor(totalMinor: bigint, rate: string): bigint {
  const r = minor(rate);
  if (r <= 0n) return 0n;
  const numerator = totalMinor * r;
  const denominator = r + 10000n;
  const q = numerator / denominator;
  return (numerator % denominator) * 2n >= denominator ? q + 1n : q;
}

// --- The basket ---------------------------------------------------------------------

export interface BasketLine {
  /** One basket line per product (and price), so scanning again adds to it. */
  readonly key: string;
  readonly product: CatalogueProduct;
  /** In thousandths of the product's unit. */
  readonly quantity: bigint;
  readonly barcode: string | null;
  /** A changed price (needs approval); null for the product's own. */
  readonly price: string | null;
}

export function unitPrice(line: BasketLine): string {
  return line.price ?? line.product.price;
}

export function basketTotals(
  lines: readonly BasketLine[],
  taxRate: string,
): {
  readonly total: bigint;
  readonly vat: bigint;
  readonly items: number;
  readonly changed: boolean;
} {
  const total = lines.reduce((sum, l) => sum + lineMinor(l.quantity, minor(unitPrice(l))), 0n);
  return {
    total,
    vat: vatMinor(total, taxRate),
    items: lines.length,
    changed: lines.some((l) => l.price !== null && l.price !== l.product.price),
  };
}

export interface Scanned {
  readonly product: CatalogueProduct;
  /** How many of the unit one scan sells (a pack's size). */
  readonly packMilli: bigint;
  readonly barcode: string | null;
}

/** Index the catalogue once: every barcode and SKU straight to its product. */
export function indexCatalogue(
  products: readonly CatalogueProduct[],
): ReadonlyMap<string, Scanned> {
  const index = new Map<string, Scanned>();
  for (const product of products) {
    index.set(`sku:${product.sku.toLowerCase()}`, { product, packMilli: 1000n, barcode: null });
    for (const b of product.barcodes) {
      index.set(`code:${b.code}`, { product, packMilli: milli(b.pack_quantity), barcode: b.code });
    }
  }
  return index;
}

/** What a scan or typed code finds: a barcode first, then a SKU. */
export function findScanned(index: ReadonlyMap<string, Scanned>, input: string): Scanned | null {
  const code = input.trim();
  if (!code) return null;
  return index.get(`code:${code}`) ?? index.get(`sku:${code.toLowerCase()}`) ?? null;
}

/** Products whose name or SKU contains every word typed (for searching by name). */
export function searchCatalogue(
  products: readonly CatalogueProduct[],
  text: string,
  limit = 12,
): CatalogueProduct[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: CatalogueProduct[] = [];
  for (const p of products) {
    const hay = `${p.name_ar} ${p.name_en} ${p.sku}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

/** Add a scan to the basket: the same product at its own price grows; anything else is a new line. */
export function addToBasket(
  lines: readonly BasketLine[],
  scanned: Scanned,
  quantity: bigint = scanned.packMilli,
): BasketLine[] {
  const existing = lines.find((l) => l.product.id === scanned.product.id && l.price === null);
  if (existing) {
    return lines.map((l) => (l === existing ? { ...l, quantity: l.quantity + quantity } : l));
  }
  return [
    ...lines,
    {
      key: `${scanned.product.id}:${String(lines.length)}:${String(Date.now())}`,
      product: scanned.product,
      quantity,
      barcode: scanned.barcode,
      price: null,
    },
  ];
}

/** A fresh key for one basket (the server returns the first sale for a repeat). */
export function newKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Today's date in a zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
}
