/**
 * 1to1OS Business — fitness centers (gyms). Pure rules: who does what, a
 * membership's dates and standing, which membership a check-in uses, and
 * the weekly classes as dated sessions.
 *
 * Dates are calendar days in the company's zone, as `YYYY-MM-DD`.
 */

export const GYM_ACTIVITY = 'fitness';
export const GYM_ROLES = ['reception', 'coach'] as const;
export type GymRole = (typeof GYM_ROLES)[number];

export const GYM_ACTIONS = ['members', 'sell', 'checkin', 'book', 'roster', 'setup'] as const;
export type GymAction = (typeof GYM_ACTIONS)[number];

/** What each role may do; the owner may do everything. */
export const ROLE_ACTIONS: Readonly<Record<GymRole, readonly GymAction[]>> = {
  reception: ['members', 'sell', 'checkin', 'book', 'roster'],
  coach: ['members', 'book', 'roster'],
};

/** How far ahead a class can be booked. */
export const BOOK_AHEAD_DAYS = 14;

const DAY_MS = 86_400_000;

function toUtc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(toUtc(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  return new Date(toUtc(date)).getUTCDay();
}

/** A membership of `days` days starting on `startsOn` ends on its last day. */
export function endsOn(startsOn: string, days: number): string {
  return addDays(startsOn, days - 1);
}

export interface MembershipFacts {
  readonly status: string;
  readonly kind: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly visits: number | null;
  readonly visitsUsed: number;
}

export type Standing = 'active' | 'not_started' | 'expired' | 'used_up' | 'cancelled';

export function standingOn(m: MembershipFacts, day: string): Standing {
  if (m.status === 'cancelled') return 'cancelled';
  if (day < m.startsOn) return 'not_started';
  if (day > m.endsOn) return 'expired';
  if (m.visits !== null && m.visitsUsed >= m.visits) return 'used_up';
  return 'active';
}

export function visitsLeft(m: MembershipFacts): number | null {
  return m.visits === null ? null : Math.max(0, m.visits - m.visitsUsed);
}

/**
 * The membership a check-in uses: a period first (it costs no visit), else
 * the pack that ends soonest. Null when none covers the day, with the
 * reason the desk should say.
 */
export function pickForCheckin<T extends MembershipFacts>(
  memberships: readonly T[],
  day: string,
): { readonly use: T } | { readonly problem: Standing | 'none' } {
  const usable = memberships.filter((m) => standingOn(m, day) === 'active');
  const sorted = [...usable].sort(
    (a, b) =>
      Number(a.kind !== 'period') - Number(b.kind !== 'period') || a.endsOn.localeCompare(b.endsOn),
  );
  if (sorted[0]) return { use: sorted[0] };
  if (memberships.length === 0) return { problem: 'none' };
  // The latest one says why: expired, used up, not started yet, or cancelled.
  const latest = [...memberships].sort((a, b) => b.endsOn.localeCompare(a.endsOn))[0];
  return { problem: latest ? standingOn(latest, day) : 'none' };
}

/** A class time "HH:MM" as minutes from midnight. */
export function minutesOf(time: string): number {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
}

export interface WeeklyClass {
  readonly id: string;
  readonly weekday: number;
  readonly startsAt: string;
}

/** Every session of the weekly classes from `from` for `days` days, by date then time. */
export function sessions<T extends WeeklyClass>(
  classes: readonly T[],
  from: string,
  days: number,
): { readonly date: string; readonly cls: T }[] {
  const out: { date: string; cls: T }[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDays(from, i);
    const weekday = weekdayOf(date);
    for (const cls of classes) if (cls.weekday === weekday) out.push({ date, cls });
  }
  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || minutesOf(a.cls.startsAt) - minutesOf(b.cls.startsAt),
  );
}

export type BookingProblem = 'past' | 'too_far' | 'wrong_day' | 'full' | 'no_membership';

/** Why a member cannot book this class on this date, or null. */
export function bookingProblem(input: {
  readonly today: string;
  readonly date: string;
  readonly weekday: number;
  readonly capacity: number;
  readonly booked: number;
  readonly covered: boolean;
}): BookingProblem | null {
  if (input.date < input.today) return 'past';
  if (input.date > addDays(input.today, BOOK_AHEAD_DAYS)) return 'too_far';
  if (weekdayOf(input.date) !== input.weekday) return 'wrong_day';
  if (!input.covered) return 'no_membership';
  if (input.booked >= input.capacity) return 'full';
  return null;
}
