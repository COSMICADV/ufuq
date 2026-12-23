import { describe, expect, it } from 'vitest';

import {
  addDays,
  bookingProblem,
  endsOn,
  pickForCheckin,
  sessions,
  standingOn,
  visitsLeft,
  weekdayOf,
} from './gym-rules.js';

const month = {
  status: 'active',
  kind: 'period',
  startsOn: '2026-12-01',
  endsOn: '2026-12-30',
  visits: null,
  visitsUsed: 0,
};
const pack = {
  status: 'active',
  kind: 'visits',
  startsOn: '2026-12-10',
  endsOn: '2027-02-07',
  visits: 12,
  visitsUsed: 11,
};

describe('memberships', () => {
  it('ends on the last day of its days', () => {
    expect(endsOn('2026-12-01', 30)).toBe('2026-12-30');
    expect(endsOn('2026-12-31', 1)).toBe('2026-12-31');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(weekdayOf('2026-12-27')).toBe(0);
  });

  it('knows where it stands on a day', () => {
    expect(standingOn(month, '2026-12-15')).toBe('active');
    expect(standingOn(month, '2026-11-30')).toBe('not_started');
    expect(standingOn(month, '2026-12-31')).toBe('expired');
    expect(standingOn({ ...pack, visitsUsed: 12 }, '2026-12-15')).toBe('used_up');
    expect(standingOn({ ...month, status: 'cancelled' }, '2026-12-15')).toBe('cancelled');
    expect(visitsLeft(pack)).toBe(1);
    expect(visitsLeft(month)).toBeNull();
  });

  it('checks in on a period before a pack, and says why it cannot', () => {
    expect(pickForCheckin([pack, month], '2026-12-15')).toEqual({ use: month });
    expect(pickForCheckin([pack, month], '2027-01-03')).toEqual({ use: pack });
    expect(pickForCheckin([month], '2027-01-03')).toEqual({ problem: 'expired' });
    expect(pickForCheckin([{ ...pack, visitsUsed: 12 }], '2026-12-20')).toEqual({
      problem: 'used_up',
    });
    expect(pickForCheckin([], '2026-12-20')).toEqual({ problem: 'none' });
  });
});

describe('classes', () => {
  const yoga = { id: 'y', weekday: 1, startsAt: '18:00' };
  const spin = { id: 's', weekday: 1, startsAt: '07:30' };
  const box = { id: 'b', weekday: 3, startsAt: '19:00' };

  it('lays the week out as dated sessions', () => {
    const week = sessions([yoga, spin, box], '2026-12-27', 7);
    expect(week.map((s) => `${s.date} ${s.cls.id}`)).toEqual([
      '2026-12-28 s',
      '2026-12-28 y',
      '2026-12-30 b',
    ]);
  });

  it('books only ahead, on the class’s day, with a membership and a place', () => {
    const base = {
      today: '2026-12-27',
      date: '2026-12-28',
      weekday: 1,
      capacity: 10,
      booked: 3,
      covered: true,
    };
    expect(bookingProblem(base)).toBeNull();
    expect(bookingProblem({ ...base, date: '2026-12-26', weekday: 6 })).toBe('past');
    expect(bookingProblem({ ...base, date: '2027-01-18' })).toBe('too_far');
    expect(bookingProblem({ ...base, date: '2026-12-29' })).toBe('wrong_day');
    expect(bookingProblem({ ...base, booked: 10 })).toBe('full');
    expect(bookingProblem({ ...base, covered: false })).toBe('no_membership');
  });
});
