/**
 * 1to1OS Business — fitness centers (gyms): the API's shapes and calls, and
 * the small sums the screens make (weekday names, the week's days).
 */
import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

function opts(locale: Locale, signal?: AbortSignal): { locale: Locale; signal?: AbortSignal } {
  return { locale, ...(signal ? { signal } : {}) };
}

export type GymRole = 'reception' | 'coach';
export type GymAction = 'members' | 'sell' | 'checkin' | 'book' | 'roster' | 'setup';
export type Standing = 'active' | 'not_started' | 'expired' | 'used_up' | 'cancelled';

export interface GymMe {
  readonly enabled: boolean;
  readonly owner: boolean;
  readonly role: GymRole | null;
  readonly actions: readonly GymAction[];
  readonly currency: string;
  readonly time_zone: string;
  readonly today: string;
}

export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly kind: 'period' | 'visits';
  readonly days: number;
  readonly visits: number | null;
  readonly price: string;
  readonly active: boolean;
}

export interface Membership {
  readonly id: string;
  readonly plan_name: string;
  readonly kind: 'period' | 'visits';
  readonly starts_on: string;
  readonly ends_on: string;
  readonly visits: number | null;
  readonly visits_left: number | null;
  readonly price: string;
  readonly paid_by: 'cash' | 'card';
  readonly standing: Standing;
  readonly created_at: string;
  readonly cancel_reason: string | null;
}

export interface MemberRow {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly current: Membership | null;
}

export interface Member extends MemberRow {
  readonly notes: string | null;
  readonly memberships: readonly Membership[];
  readonly checkins: readonly { readonly at: string; readonly plan_name: string }[];
  readonly bookings: readonly {
    readonly id: string;
    readonly class_name: string;
    readonly on_date: string;
    readonly starts_at: string;
    readonly status: string;
  }[];
}

export interface Checkin {
  readonly id: string;
  readonly member: { readonly id: string; readonly name: string; readonly phone: string };
  readonly membership: Membership;
  readonly at: string;
  readonly again: boolean;
}

export interface GymClass {
  readonly id: string;
  readonly name: string;
  readonly coach: { readonly id: string; readonly name: string } | null;
  readonly weekday: number;
  readonly starts_at: string;
  readonly minutes: number;
  readonly capacity: number;
  readonly active: boolean;
}

export interface Session {
  readonly class: GymClass;
  readonly on_date: string;
  readonly booked: number;
}

export interface Booking {
  readonly id: string;
  readonly member: { readonly id: string; readonly name: string; readonly phone: string };
  readonly status: 'booked' | 'attended' | 'cancelled';
}

export interface GymStaffRow {
  readonly employee_id: string;
  readonly name: string;
  readonly role: GymRole | null;
}

export interface GymDashboard {
  readonly today: string;
  readonly checkins_today: number;
  readonly active_members: number;
  readonly sales_today: { readonly count: number; readonly cash: string; readonly card: string };
  readonly expiring: readonly {
    readonly member: { readonly id: string; readonly name: string; readonly phone: string };
    readonly plan_name: string;
    readonly ends_on: string;
    readonly visits_left: number | null;
  }[];
  readonly classes_today: readonly Session[];
}

// --- Calls ----------------------------------------------------------------------------

export const loadGymMe = (locale: Locale, signal?: AbortSignal): Promise<GymMe> =>
  fetchOne<GymMe>('/gym/me', opts(locale, signal));

export const loadDashboard = (locale: Locale, signal?: AbortSignal): Promise<GymDashboard> =>
  fetchOne<GymDashboard>('/gym/dashboard', opts(locale, signal));

export const loadPlans = (locale: Locale, signal?: AbortSignal): Promise<Plan[]> =>
  fetchOne<Plan[]>('/gym/plans', opts(locale, signal));

export function savePlan(
  locale: Locale,
  id: string | null,
  body: Omit<Plan, 'id'>,
): Promise<Plan[]> {
  return fetchOne<Plan[]>(id ? `/gym/plans/${id}` : '/gym/plans', {
    locale,
    method: id ? 'PUT' : 'POST',
    body,
  });
}

export const loadClasses = (locale: Locale, signal?: AbortSignal): Promise<GymClass[]> =>
  fetchOne<GymClass[]>('/gym/classes', opts(locale, signal));

export function saveClass(
  locale: Locale,
  id: string | null,
  body: {
    readonly name: string;
    readonly coach_id: string | null;
    readonly weekday: number;
    readonly starts_at: string;
    readonly minutes: number;
    readonly capacity: number;
    readonly active: boolean;
  },
): Promise<GymClass[]> {
  return fetchOne<GymClass[]>(id ? `/gym/classes/${id}` : '/gym/classes', {
    locale,
    method: id ? 'PUT' : 'POST',
    body,
  });
}

export const loadGymStaff = (locale: Locale, signal?: AbortSignal): Promise<GymStaffRow[]> =>
  fetchOne<GymStaffRow[]>('/gym/staff', opts(locale, signal));

export function setGymStaff(
  locale: Locale,
  employeeId: string,
  role: GymRole | null,
): Promise<GymStaffRow[]> {
  return fetchOne<GymStaffRow[]>(`/gym/staff/${employeeId}`, {
    locale,
    method: 'PUT',
    body: { role },
  });
}

export function findMembers(locale: Locale, q: string, signal?: AbortSignal): Promise<MemberRow[]> {
  return fetchOne<MemberRow[]>('/gym/members', {
    ...opts(locale, signal),
    query: q.trim() ? { q: q.trim() } : {},
  });
}

export const loadMember = (locale: Locale, id: string, signal?: AbortSignal): Promise<Member> =>
  fetchOne<Member>(`/gym/members/${id}`, opts(locale, signal));

export function addMember(
  locale: Locale,
  body: { readonly name: string; readonly phone: string },
): Promise<Member> {
  return fetchOne<Member>('/gym/members', { locale, method: 'POST', body });
}

export function sellMembership(
  locale: Locale,
  body: {
    readonly client_key: string;
    readonly customer_id: string;
    readonly plan_id: string;
    readonly starts_on?: string;
    readonly paid_by: 'cash' | 'card';
  },
): Promise<Member> {
  return fetchOne<Member>('/gym/memberships', { locale, method: 'POST', body });
}

export function cancelMembership(locale: Locale, id: string, reason: string): Promise<Member> {
  return fetchOne<Member>(`/gym/memberships/${id}/cancel`, {
    locale,
    method: 'POST',
    body: { reason },
  });
}

export function checkIn(locale: Locale, customerId: string): Promise<Checkin> {
  return fetchOne<Checkin>('/gym/checkins', {
    locale,
    method: 'POST',
    body: { customer_id: customerId },
  });
}

export const loadCheckinsToday = (locale: Locale, signal?: AbortSignal): Promise<Checkin[]> =>
  fetchOne<Checkin[]>('/gym/checkins/today', opts(locale, signal));

export function loadTimetable(
  locale: Locale,
  from: string | null,
  signal?: AbortSignal,
): Promise<Session[]> {
  return fetchOne<Session[]>('/gym/timetable', {
    ...opts(locale, signal),
    query: from ? { from } : {},
  });
}

export function loadRoster(
  locale: Locale,
  classId: string,
  onDate: string,
  signal?: AbortSignal,
): Promise<Booking[]> {
  return fetchOne<Booking[]>(`/gym/classes/${classId}/roster`, {
    ...opts(locale, signal),
    query: { on_date: onDate },
  });
}

export function book(
  locale: Locale,
  body: { readonly class_id: string; readonly on_date: string; readonly customer_id: string },
): Promise<Booking[]> {
  return fetchOne<Booking[]>('/gym/bookings', { locale, method: 'POST', body });
}

export function bookingStep(
  locale: Locale,
  id: string,
  step: 'cancel' | 'attend' | 'unattend',
): Promise<Booking[]> {
  return fetchOne<Booking[]>(`/gym/bookings/${id}/${step}`, { locale, method: 'PATCH' });
}

// --- Sums -----------------------------------------------------------------------------

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The weekday's name in the reader's language: 0 = Sunday … 6 = Saturday. */
export function weekdayName(
  weekday: number,
  locale: Locale,
  style: 'long' | 'short' = 'long',
): string {
  // 2026-12-27 is a Sunday.
  const date = new Date(Date.UTC(2026, 11, 27 + weekday));
  return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(date);
}

/** "Mon 28 Dec" for a calendar day. */
export function dayLabel(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** Sessions grouped by date, in order. */
export function byDay(sessions: readonly Session[]): { date: string; sessions: Session[] }[] {
  const out: { date: string; sessions: Session[] }[] = [];
  for (const s of sessions) {
    const last = out[out.length - 1];
    if (last && last.date === s.on_date) last.sessions.push(s);
    else out.push({ date: s.on_date, sessions: [s] });
  }
  return out;
}

/** The tone a membership's standing is shown in. */
export function standingTone(standing: Standing): 'success' | 'info' | 'danger' | 'cancelled' {
  if (standing === 'active') return 'success';
  if (standing === 'not_started') return 'info';
  if (standing === 'cancelled') return 'cancelled';
  return 'danger';
}
