/** Reading a company's timed offers as they stand at a moment on its clock. */

import type { TenantClient } from '@ufuq/db';

import { calendarDateIn, dayOfWeek, instantAt } from '../attendance/zoned-time.js';

import { offerRuns } from './offer-rules.js';
import type { LocalMoment, Offer } from './offer-rules.js';
import { money } from './restaurant-rules.js';

export function localMoment(at: Date, timeZone: string): LocalMoment {
  const date = calendarDateIn(at, timeZone);
  const sinceMidnight = at.getTime() - instantAt(date, 0, timeZone).getTime();
  return {
    weekday: dayOfWeek(date) || 7,
    minutes: Math.min(24 * 60 - 1, Math.floor(sinceMidnight / 60_000)),
  };
}

/** Every offer switched on, and which of them run at `at`. */
export async function offersAt(
  tx: TenantClient,
  companyId: string,
  at: Date,
): Promise<{ readonly all: Offer[]; readonly running: Offer[]; readonly now: LocalMoment }> {
  const [company, rows] = await Promise.all([
    tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } }),
    tx.menuOffer.findMany({
      where: { active: true, archivedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const now = localMoment(at, company.timezone);
  const all = rows.map(
    (r): Offer => ({
      id: r.id,
      name: r.name,
      percent: money(r.percent),
      days: r.days,
      startTime: r.startTime,
      endTime: r.endTime,
      categoryIds: r.categoryIds,
      itemIds: r.itemIds,
    }),
  );
  return { all, running: all.filter((o) => offerRuns(o, now)), now };
}
