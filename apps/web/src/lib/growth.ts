/**
 * 1to1OS Business — Restaurants & Cafés: delivery areas and apps, timed
 * offers and table bookings, as the /restaurant API returns them.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { fromMinor, percentMinor, toMinor } from './restaurant';
import type { Menu } from './restaurant';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

/** Create without an id, change with one. */
function save<T>(locale: Locale, path: string, id: string | null, body: unknown): Promise<T> {
  return fetchOne<T>(id ? `${path}/${id}` : path, {
    locale,
    method: id ? 'PATCH' : 'POST',
    body,
  });
}

// --- Delivery areas and apps ---------------------------------------------------

export interface DeliveryZone {
  readonly id: string;
  readonly branch_id: string;
  readonly name: string;
  readonly fee: string;
  readonly min_order: string;
}

export function loadZones(
  locale: Locale,
  branchId: string | null,
  signal?: AbortSignal,
): Promise<DeliveryZone[]> {
  return fetchOne<DeliveryZone[]>('/restaurant/delivery/zones', {
    ...opts(locale, signal),
    query: branchId ? { branch_id: branchId } : {},
  });
}

export function saveZone(
  locale: Locale,
  id: string | null,
  body: {
    readonly branch_id?: string;
    readonly name: string;
    readonly fee: string;
    readonly min_order: string;
    readonly archived?: boolean;
  },
): Promise<DeliveryZone[]> {
  return save(locale, '/restaurant/delivery/zones', id, body);
}

export interface DeliveryApp {
  readonly id: string;
  readonly name: string;
  /** Owner only. */
  readonly commission?: string;
}

export function loadDeliveryApps(locale: Locale, signal?: AbortSignal): Promise<DeliveryApp[]> {
  return fetchOne<DeliveryApp[]>('/restaurant/delivery/apps', opts(locale, signal));
}

export function saveDeliveryApp(
  locale: Locale,
  id: string | null,
  body: { readonly name: string; readonly commission: string; readonly archived?: boolean },
): Promise<DeliveryApp[]> {
  return save(locale, '/restaurant/delivery/apps', id, body);
}

// --- Timed offers --------------------------------------------------------------

export interface Offer {
  readonly id: string;
  readonly name: string;
  readonly percent: string;
  /** ISO weekdays, 1 Monday … 7 Sunday; empty: every day. */
  readonly days: readonly number[];
  readonly start_time: string;
  readonly end_time: string;
  readonly category_ids: readonly string[];
  readonly item_ids: readonly string[];
  readonly active: boolean;
}
export type OfferInput = Omit<Offer, 'id'> & { readonly archived?: boolean };

export function loadOffers(locale: Locale, signal?: AbortSignal): Promise<Offer[]> {
  return fetchOne<Offer[]>('/restaurant/menu/offers', opts(locale, signal));
}

export function saveOffer(locale: Locale, id: string | null, body: OfferInput): Promise<Offer[]> {
  return save(locale, '/restaurant/menu/offers', id, body);
}

/** A price less a percentage, rounded once — the server's own sum. */
export function lessPercent(price: string, percent: string): string {
  const full = toMinor(price);
  return fromMinor(full - percentMinor(full, percent));
}

/** The till's menu: a dish in a running offer costs what the server will charge. */
export function withOffers(menu: Menu): Menu {
  return {
    ...menu,
    items: menu.items.map((item) => {
      const { offer } = item;
      if (!offer) return item;
      return {
        ...item,
        full_price: item.price,
        price: lessPercent(item.price, offer.percent),
        sizes: item.sizes.map((s) => ({ ...s, price: lessPercent(s.price, offer.percent) })),
      };
    }),
  };
}

// --- Bookings --------------------------------------------------------------------

export const RESERVATION_STATUSES = ['booked', 'seated', 'done', 'cancelled', 'no_show'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export interface Reservation {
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

export interface ReservationInput {
  readonly branch_id?: string;
  readonly table_id: string | null;
  readonly name: string;
  readonly phone: string;
  readonly guests: number;
  readonly date: string;
  readonly time: string;
  readonly minutes: number;
  readonly note: string | null;
}

export function loadReservations(
  locale: Locale,
  branchId: string,
  date: string,
  signal?: AbortSignal,
): Promise<Reservation[]> {
  return fetchOne<Reservation[]>('/restaurant/reservations', {
    ...opts(locale, signal),
    query: { branch_id: branchId, date },
  });
}

export function saveReservation(
  locale: Locale,
  id: string | null,
  body: ReservationInput,
): Promise<Reservation> {
  return save(locale, '/restaurant/reservations', id, body);
}

export function setReservationStatus(
  locale: Locale,
  id: string,
  status: ReservationStatus,
): Promise<Reservation> {
  return fetchOne<Reservation>(`/restaurant/reservations/${id}/status`, {
    locale,
    method: 'PATCH',
    body: { status },
  });
}

/** What may happen to a booking next. */
export function nextStatuses(status: ReservationStatus): readonly ReservationStatus[] {
  if (status === 'booked') return ['seated', 'no_show', 'cancelled'];
  if (status === 'seated') return ['done', 'booked'];
  return ['booked'];
}

/** A moment as the company's calendar day and clock: "2026-12-30", "20:00". */
export function localParts(at: Date, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year ?? ''}-${parts.month ?? ''}-${parts.day ?? ''}`,
    time: `${parts.hour ?? ''}:${parts.minute ?? ''}`,
  };
}

/** The calendar day `by` days after a "YYYY-MM-DD". */
export function shiftDay(date: string, by: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + by);
  return day.toISOString().slice(0, 10);
}
