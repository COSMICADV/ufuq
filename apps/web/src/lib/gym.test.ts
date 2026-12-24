import { describe, expect, it } from 'vitest';

import { addDays, byDay, standingTone, weekdayName } from './gym';
import type { Session } from './gym';

const cls = (id: string) => ({
  id,
  name: id,
  coach: null,
  weekday: 1,
  starts_at: '18:00',
  minutes: 60,
  capacity: 10,
  active: true,
});

describe('gym screens', () => {
  it('names weekdays in the reader’s language, Sunday first', () => {
    expect(weekdayName(0, 'en')).toBe('Sunday');
    expect(weekdayName(6, 'en', 'short')).toBe('Sat');
    expect(weekdayName(5, 'ar')).toBe('الجمعة');
  });

  it('groups the week’s sessions by day', () => {
    const sessions: Session[] = [
      { class: cls('a'), on_date: '2026-12-28', booked: 1 },
      { class: cls('b'), on_date: '2026-12-28', booked: 0 },
      { class: cls('c'), on_date: '2026-12-30', booked: 2 },
    ];
    expect(byDay(sessions).map((d) => [d.date, d.sessions.length])).toEqual([
      ['2026-12-28', 2],
      ['2026-12-30', 1],
    ]);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('colours a membership by where it stands', () => {
    expect(standingTone('active')).toBe('success');
    expect(standingTone('expired')).toBe('danger');
    expect(standingTone('used_up')).toBe('danger');
    expect(standingTone('cancelled')).toBe('cancelled');
  });
});

describe('gym invites', () => {
  it('builds the link in the gym’s language, and a WhatsApp link from any phone format', async () => {
    const { inviteLink, whatsappLink } = await import('./gym');
    const invite = {
      path: '/join/gym/abc',
      token: 'abc',
      expires_at: '',
      member: { id: '', name: '', phone: '' },
    };
    expect(inviteLink('https://app.1to1os.com', 'ar', invite)).toBe(
      'https://app.1to1os.com/ar/join/gym/abc',
    );
    expect(whatsappLink('+20 100 123-4567', 'hi there')).toBe(
      'https://wa.me/201001234567?text=hi%20there',
    );
    expect(whatsappLink('0020 100 1234567', 'x')).toBe('https://wa.me/201001234567?text=x');
  });
});
