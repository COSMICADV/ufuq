import { describe, expect, it } from 'vitest';

import { lessPercent, localParts, nextStatuses, shiftDay, withOffers } from './growth';
import { soldLines, stationTickets } from './restaurant';
import type { Menu, OrderLine } from './restaurant';

describe('timed offers at the till', () => {
  it('rounds as the server does', () => {
    // The API test's own figures.
    expect(lessPercent('65.00', '20')).toBe('52.00');
    expect(lessPercent('10.05', '33')).toBe('6.73');
    expect(lessPercent('10.00', '100.00')).toBe('0.00');
  });

  it('changes only the dishes in an offer, their sizes too, and keeps the full price', () => {
    const item = (id: string, more: object) => ({ id, price: '40.00', sizes: [], ...more });
    const menu = withOffers({
      categories: [],
      can_manage: false,
      items: [
        item('fries', { offer: { name: 'Happy hour', percent: '25.00' } }),
        item('burger', {
          offer: { name: 'Happy hour', percent: '25.00' },
          sizes: [{ id: 'd', name: 'Double', price: '160.00' }],
        }),
        item('cola', { offer: null }),
      ],
    } as unknown as Menu);
    expect(menu.items.map((i) => [i.price, i.full_price])).toEqual([
      ['30.00', '40.00'],
      ['30.00', '40.00'],
      ['40.00', undefined],
    ]);
    expect(menu.items[1]?.sizes[0]?.price).toBe('120.00');
  });
});

describe('combos', () => {
  const line = (id: string, more: object = {}) =>
    ({ id, name: id, quantity: 1, combo_of: null, station: null, ...more }) as unknown as OrderLine;
  const bar = { id: 'bar', name: 'Bar' };
  const items = [
    line('combo'),
    line('fries', { combo_of: 'combo' }),
    line('cola', { combo_of: 'combo', station: bar }),
  ];

  it('the bill shows what was sold; the kitchen gets every part at its station', () => {
    expect(soldLines({ items }).map((l) => l.id)).toEqual(['combo']);
    expect(stationTickets(items).map((x) => [x.station?.name ?? null, x.lines.length])).toEqual([
      [null, 2],
      ['Bar', 1],
    ]);
  });
});

describe('bookings', () => {
  it('reads the company clock, not the browser’s', () => {
    expect(localParts(new Date('2026-12-30T22:30:00Z'), 'Africa/Cairo')).toEqual({
      date: '2026-12-31',
      time: '00:30',
    });
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('offers only the steps that make sense', () => {
    expect(nextStatuses('booked')).toEqual(['seated', 'no_show', 'cancelled']);
    expect(nextStatuses('done')).toEqual(['booked']);
  });
});
