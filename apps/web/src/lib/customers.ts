/**
 * Supermarket customers and their account: the shapes /supermarket/customers
 * returns and the calls the till and the customer pages make.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

export interface Customer {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly notes: string | null;
  readonly credit_limit: string;
  readonly balance: string;
  readonly available: string;
  readonly oldest_unpaid_days: number | null;
  readonly archived: boolean;
  readonly created_at: string;
}

export interface CustomerEntry {
  readonly id: string;
  readonly kind: 'sale' | 'refund' | 'void' | 'payment' | 'adjustment';
  readonly amount: string;
  readonly sale: { readonly id: string; readonly number: number } | null;
  readonly method: string | null;
  readonly note: string | null;
  readonly at: string;
}

export interface CustomerDetail extends Customer {
  readonly entries: readonly CustomerEntry[];
  readonly sales: readonly {
    readonly id: string;
    readonly number: number;
    readonly kind: string;
    readonly status: string;
    readonly total: string;
    readonly at: string;
  }[];
}

export interface Statement {
  readonly customer: Customer;
  readonly month: string;
  readonly opening: string;
  readonly closing: string;
  readonly entries: readonly CustomerEntry[];
}

const BASE = '/supermarket/customers';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

export function loadCustomers(
  locale: Locale,
  query: { readonly q?: string; readonly owing?: 'true' | 'false' },
  signal?: AbortSignal,
): Promise<Customer[]> {
  return fetchOne<Customer[]>(BASE, { ...opts(locale, signal), query: { ...query } });
}

export function lookupCustomer(locale: Locale, phone: string): Promise<Customer> {
  return fetchOne<Customer>(`${BASE}/lookup`, { locale, query: { phone } });
}

export function loadCustomer(
  locale: Locale,
  id: string,
  signal?: AbortSignal,
): Promise<CustomerDetail> {
  return fetchOne<CustomerDetail>(`${BASE}/${id}`, opts(locale, signal));
}

export function createCustomer(
  locale: Locale,
  body: {
    readonly phone: string;
    readonly name: string;
    readonly notes?: string | null;
    readonly credit_limit?: string;
  },
): Promise<Customer> {
  return fetchOne<Customer>(BASE, { locale, method: 'POST', body });
}

export function updateCustomer(
  locale: Locale,
  id: string,
  body: {
    readonly phone?: string;
    readonly name?: string;
    readonly notes?: string | null;
    readonly credit_limit?: string;
    readonly archived?: boolean;
  },
): Promise<Customer> {
  return fetchOne<Customer>(`${BASE}/${id}`, { locale, method: 'PATCH', body });
}

export function loadStatement(
  locale: Locale,
  id: string,
  month: string,
  signal?: AbortSignal,
): Promise<Statement> {
  return fetchOne<Statement>(`${BASE}/${id}/statement`, {
    ...opts(locale, signal),
    query: { month },
  });
}

export function takePayment(
  locale: Locale,
  id: string,
  body: { readonly client_key: string; readonly method_id: string; readonly amount: string },
): Promise<CustomerDetail> {
  return fetchOne<CustomerDetail>(`${BASE}/${id}/payments`, { locale, method: 'POST', body });
}

export function adjustBalance(
  locale: Locale,
  id: string,
  body: { readonly amount: string; readonly note: string },
): Promise<CustomerDetail> {
  return fetchOne<CustomerDetail>(`${BASE}/${id}/adjustments`, { locale, method: 'POST', body });
}

/** A WhatsApp link with a polite reminder of what is owed (wa.me needs digits only). */
export function whatsappReminder(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}
