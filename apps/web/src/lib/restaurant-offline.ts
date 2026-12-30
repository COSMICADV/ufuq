/**
 * The restaurant's till without a connection. An order that cannot be sent is
 * kept in this browser with the moment it was taken (lib/offline.ts, shared
 * with the store's till) and its ticket is printed under a short name — K1,
 * K2 — which also goes out in the order's notes, so the kitchen can match
 * the paper to the screen once the order arrives.
 */

import { fromMinor, toMinor } from './restaurant';
import type { Order, OrderInput, OrderLine, RestaurantMe } from './restaurant';

const COUNTER = 'ufuq.restaurant.offline-number';

/** Whose orders are waiting on this device. */
export function queueKey(me: Pick<RestaurantMe, 'employee_id' | 'branches'>): string {
  return `restaurant.${me.employee_id ?? `owner.${me.branches[0]?.id ?? ''}`}`;
}

/** The next short name on this device. */
export function nextOfflineLabel(): string {
  let last = 0;
  try {
    last = Number.parseInt(window.localStorage.getItem(COUNTER) ?? '0', 10) || 0;
    window.localStorage.setItem(COUNTER, String((last % 999) + 1));
  } catch {
    // Storage unavailable: the order could not be kept either.
  }
  return `K${String((last % 999) + 1)}`;
}

/**
 * What needs the server before it can be promised: a supervisor's PIN is
 * never written to the device, and a stamp card may have been used elsewhere.
 */
export function needsConnection(input: OrderInput): boolean {
  return input.approval !== undefined || input.redeem_line !== undefined;
}

/** The order as it will be sent later. */
export function offlineBody(input: OrderInput, label: string, takenAt: Date): OrderInput {
  const notes = [label, input.notes].filter(Boolean).join(' · ').slice(0, 500);
  return { ...input, notes, taken_at: takenAt.toISOString() };
}

/** Enough of an order to print it: the server's own copy comes later. */
export function offlineOrder(value: {
  readonly input: OrderInput;
  readonly label: string;
  readonly takenAt: Date;
  readonly branch: { readonly id: string; readonly name: string };
  readonly table: { readonly id: string; readonly label: string } | null;
  readonly lines: readonly OrderLine[];
  readonly totals: NonNullable<Order['totals']>;
  readonly methodName: (id: string) => string;
}): Order {
  const { input, totals, takenAt } = value;
  const paid = (input.payments ?? []).reduce((sum, p) => sum + toMinor(p.amount), 0n);
  const due = toMinor(totals.total) - paid;
  return {
    id: input.client_key,
    branch: value.branch,
    number: 0,
    offline_label: value.label,
    type: input.type,
    status: 'new',
    table: value.table,
    waiter: null,
    customer_name: input.customer_name ?? null,
    customer_phone: input.customer_phone ?? null,
    delivery_address: input.delivery_address ?? null,
    notes: input.notes ?? null,
    items: value.lines,
    created_by: '',
    created_at: takenAt.toISOString(),
    preparing_at: null,
    ready_at: null,
    fulfilled_at: null,
    cancelled_at: null,
    cancel_reason: null,
    totals,
    payment: {
      status: due <= 0n ? 'paid' : 'unpaid',
      paid: fromMinor(paid),
      refunded: '0.00',
      due: fromMinor(due > 0n ? due : 0n),
      lines: (input.payments ?? []).map((p, index) => ({
        id: String(index),
        type: 'payment' as const,
        method_id: p.method_id,
        method: value.methodName(p.method_id),
        kind: 'other' as const,
        amount: p.amount,
        tip: p.tip ?? '0.00',
        reason: null,
        at: takenAt.toISOString(),
      })),
    },
  };
}
