/**
 * 1to1OS Business — Supermarket buying: the shapes /supermarket/purchasing
 * returns and the calls its screens make. Quantities and money stay decimal
 * strings; the server checks and prices everything again.
 */

import type { Locale } from '@ufuq/i18n';

import { ApiError, fetchOne } from './api-client';

export type OrderStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'partially_received'
  | 'received'
  | 'closed'
  | 'cancelled';
export type BillStatus = 'matched' | 'needs_review' | 'approved' | 'paid' | 'cancelled';

export interface BuyingOptions {
  readonly suppliers: readonly { readonly id: string; readonly name: string }[];
  readonly warehouses: readonly {
    readonly id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly branch: string | null;
  }[];
  readonly products: readonly BuyingProduct[];
  readonly can_approve: boolean;
  readonly can_create: boolean;
  readonly can_receive: boolean;
  /** The owner adds a supplier from the order form. */
  readonly can_add_supplier: boolean;
  /** A store's branch managers order some goods without approval (★); not a restaurant's. */
  readonly direct_orders: boolean;
}

export interface BuyingProduct {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly sku: string;
  readonly unit: string;
  readonly cost: string;
  readonly supplier_id: string | null;
  readonly sold_by_weight: boolean;
  readonly order_direct: boolean;
}

export interface ReorderRow {
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly unit: string;
  readonly supplier_id: string | null;
  readonly unit_cost: string;
  readonly minimum: string;
  readonly on_hand: string;
  readonly on_order: string;
  readonly suggested: string;
}

export interface PurchaseOrder {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly supplier: { readonly id: string; readonly name: string };
  readonly warehouse: { readonly id: string; readonly name_ar: string; readonly name_en: string };
  readonly note: string | null;
  readonly expected_on: string | null;
  readonly total: string;
  readonly created_at: string;
  readonly created_by: string;
  readonly submitted_at: string | null;
  readonly approved_at: string | null;
  readonly approved_by: string | null;
  readonly auto_approved: boolean;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly product_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly unit: string;
    readonly sold_by_weight: boolean;
    readonly quantity: string;
    readonly unit_cost: string;
    readonly line_total: string;
    readonly received: string;
    readonly damaged: string;
    readonly billed: string;
    readonly outstanding: string;
  }[];
  readonly receipts: readonly {
    readonly id: string;
    readonly received_at: string;
    readonly received_by: string;
    readonly note: string | null;
    readonly lines: readonly {
      readonly line_id: string;
      readonly quantity: string;
      readonly damaged: string;
      readonly lot_code: string | null;
      readonly expiry_date: string | null;
    }[];
  }[];
  readonly bills: readonly {
    readonly id: string;
    readonly reference: string;
    readonly status: string;
    readonly total: string;
  }[];
}

export interface SupplierBill {
  readonly id: string;
  readonly reference: string;
  readonly bill_date: string;
  readonly status: BillStatus;
  readonly total: string;
  readonly order: { readonly id: string; readonly number: number };
  readonly supplier: { readonly id: string; readonly name: string };
  readonly mismatches: readonly {
    readonly line_id: string;
    readonly reason: 'more_than_received' | 'price_differs';
    readonly billed: string;
    readonly expected: string;
    readonly product: string;
  }[];
  readonly lines: readonly {
    readonly line_id: string;
    readonly name_ar: string;
    readonly name_en: string;
    readonly quantity: string;
    readonly unit_price: string;
    readonly line_total: string;
  }[];
  readonly approve_note: string | null;
  readonly approved_at: string | null;
  readonly paid_at: string | null;
  readonly payment_method: string | null;
  readonly payment_reference: string | null;
  readonly created_at: string;
}

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

const BASE = '/supermarket/purchasing';

export function loadBuyingOptions(locale: Locale, signal?: AbortSignal): Promise<BuyingOptions> {
  return fetchOne<BuyingOptions>(`${BASE}/options`, opts(locale, signal));
}

export function loadReorder(
  locale: Locale,
  warehouseId: string,
  signal?: AbortSignal,
): Promise<ReorderRow[]> {
  return fetchOne<ReorderRow[]>(`${BASE}/reorder`, {
    ...opts(locale, signal),
    query: { warehouse_id: warehouseId },
  });
}

export function loadOrders(
  locale: Locale,
  query: { readonly status?: OrderStatus },
  signal?: AbortSignal,
): Promise<PurchaseOrder[]> {
  return fetchOne<PurchaseOrder[]>(`${BASE}/orders`, {
    ...opts(locale, signal),
    query: { ...query },
  });
}

export function loadOrder(
  locale: Locale,
  id: string,
  signal?: AbortSignal,
): Promise<PurchaseOrder> {
  return fetchOne<PurchaseOrder>(`${BASE}/orders/${id}`, opts(locale, signal));
}

export function createOrder(
  locale: Locale,
  body: {
    readonly supplier_id: string;
    readonly warehouse_id: string;
    readonly note?: string | null;
    readonly expected_on?: string | null;
    readonly lines: readonly {
      readonly product_id: string;
      readonly quantity: string;
      readonly unit_cost?: string;
    }[];
    readonly submit: boolean;
  },
): Promise<PurchaseOrder> {
  return fetchOne<PurchaseOrder>(`${BASE}/orders`, { locale, method: 'POST', body });
}

export function orderAction(
  locale: Locale,
  id: string,
  action: 'submit' | 'approve' | 'cancel' | 'close',
  reason?: string,
): Promise<PurchaseOrder> {
  return fetchOne<PurchaseOrder>(`${BASE}/orders/${id}/${action}`, {
    locale,
    method: 'POST',
    ...(reason !== undefined ? { body: { reason } } : {}),
  });
}

export function receiveOrder(
  locale: Locale,
  id: string,
  body: {
    readonly client_key: string;
    readonly note?: string | null;
    readonly lines: readonly {
      readonly line_id: string;
      readonly quantity: string;
      readonly damaged?: string;
      readonly lot_code?: string | null;
      readonly expiry_date?: string | null;
    }[];
  },
): Promise<PurchaseOrder> {
  return fetchOne<PurchaseOrder>(`${BASE}/orders/${id}/receipts`, { locale, method: 'POST', body });
}

export function recordBill(
  locale: Locale,
  id: string,
  body: {
    readonly reference: string;
    readonly bill_date: string;
    readonly lines: readonly {
      readonly line_id: string;
      readonly quantity: string;
      readonly unit_price: string;
    }[];
  },
): Promise<SupplierBill> {
  return fetchOne<SupplierBill>(`${BASE}/orders/${id}/bills`, { locale, method: 'POST', body });
}

export function loadBills(
  locale: Locale,
  query: { readonly status?: BillStatus },
  signal?: AbortSignal,
): Promise<SupplierBill[]> {
  return fetchOne<SupplierBill[]>(`${BASE}/bills`, {
    ...opts(locale, signal),
    query: { ...query },
  });
}

export function approveBill(locale: Locale, id: string, note: string): Promise<SupplierBill> {
  return fetchOne<SupplierBill>(`${BASE}/bills/${id}/approve`, {
    locale,
    method: 'POST',
    body: { note },
  });
}

export function payBill(
  locale: Locale,
  id: string,
  body: { readonly method: string; readonly reference?: string | null },
): Promise<SupplierBill> {
  return fetchOne<SupplierBill>(`${BASE}/bills/${id}/pay`, { locale, method: 'POST', body });
}

/** Orders still expecting goods. */
export function isOpen(status: OrderStatus): boolean {
  return status === 'approved' || status === 'partially_received';
}

export function statusTone(
  status: OrderStatus | BillStatus,
): 'success' | 'warning' | 'danger' | 'info' | 'cancelled' {
  switch (status) {
    case 'received':
    case 'paid':
    case 'matched':
      return 'success';
    case 'submitted':
    case 'needs_review':
    case 'partially_received':
      return 'warning';
    case 'cancelled':
    case 'closed':
      return 'cancelled';
    default:
      return 'info';
  }
}

/**
 * The message key for a purchasing failure the till's messages do not cover:
 * an invoice number used twice, a product twice on one order, more received
 * than is still to come. `null` means use the shared supermarket message.
 */
export function buyingProblemKey(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.fields.reference?.[0] === 'already_taken')
    return 'supermarket.buying.problem_reference';
  if (error.fields.lines?.[0] === 'duplicate') return 'supermarket.buying.problem_duplicate';
  for (const [field, issues] of Object.entries(error.fields)) {
    if (field.endsWith('.quantity') && issues[0] === 'too_large')
      return 'supermarket.buying.problem_too_many';
  }
  return null;
}

/** A new supplier, from the order form; the catalogue keeps the rest of its details. */
export function addSupplier(
  locale: Locale,
  body: { name: string; phone: string | null },
): Promise<{ id: string; name: string }> {
  return fetchOne<{ id: string; name: string }>('/suppliers', { locale, method: 'POST', body });
}
