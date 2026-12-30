import { Decimal } from '@ufuq/money';
import { describe, expect, it } from 'vitest';

import { minutesToChange, offerCovers, offerFor, offerPrice, offerRuns } from './offer-rules.js';
import type { Offer } from './offer-rules.js';

const m = (value: string): Decimal => Decimal.parse(value, 2);
const at = (weekday: number, time: string) => ({
  weekday,
  minutes: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)),
});
const offer = (more: Partial<Offer> = {}): Offer => ({
  id: 'o',
  name: 'Happy hour',
  percent: m('20'),
  days: [],
  startTime: '16:00',
  endTime: '18:00',
  categoryIds: [],
  itemIds: [],
  ...more,
});

describe('when an offer runs', () => {
  it('from its start up to, not including, its end, on its days', () => {
    const o = offer({ days: [7, 1] });
    expect(offerRuns(o, at(1, '15:59'))).toBe(false);
    expect(offerRuns(o, at(1, '16:00'))).toBe(true);
    expect(offerRuns(o, at(1, '17:59'))).toBe(true);
    expect(offerRuns(o, at(1, '18:00'))).toBe(false);
    expect(offerRuns(o, at(2, '17:00'))).toBe(false);
  });

  it('past midnight it still belongs to the day it started', () => {
    const o = offer({ days: [7], startTime: '22:00', endTime: '02:00' });
    expect(offerRuns(o, at(7, '23:00'))).toBe(true);
    expect(offerRuns(o, at(1, '01:59'))).toBe(true);
    expect(offerRuns(o, at(7, '01:00'))).toBe(false);
    expect(offerRuns(o, at(1, '22:30'))).toBe(false);
  });

  it('the same start and end is the whole day', () => {
    const o = offer({ startTime: '00:00', endTime: '00:00' });
    expect(offerRuns(o, at(3, '00:00'))).toBe(true);
    expect(offerRuns(o, at(3, '23:59'))).toBe(true);
  });

  it('knows when to look again', () => {
    expect(minutesToChange([], at(1, '10:00'))).toBeNull();
    expect(minutesToChange([offer()], at(1, '15:30'))).toBe(30);
    expect(minutesToChange([offer()], at(1, '17:00'))).toBe(60);
    expect(minutesToChange([offer()], at(1, '16:00'))).toBe(120);
    expect(minutesToChange([offer()], at(1, '19:00'))).toBe(21 * 60);
  });
});

describe('what a dish gets', () => {
  const latte = { id: 'latte', categoryId: 'coffee' };

  it('covers the whole menu, a category or a dish', () => {
    expect(offerCovers(offer(), latte)).toBe(true);
    expect(offerCovers(offer({ categoryIds: ['coffee'] }), latte)).toBe(true);
    expect(offerCovers(offer({ itemIds: ['latte'] }), latte)).toBe(true);
    expect(offerCovers(offer({ categoryIds: ['food'], itemIds: ['tea'] }), latte)).toBe(false);
  });

  it('gives the largest offer, never two together', () => {
    const best = offerFor([offer(), offer({ id: 'p', percent: m('30') })], latte);
    expect(best?.id).toBe('p');
    expect(offerFor([offer({ itemIds: ['tea'] })], latte)).toBeNull();
  });

  it('takes the percentage off once, rounded to a piaster', () => {
    expect(offerPrice(m('65.00'), m('20')).toString()).toBe('52.00');
    expect(offerPrice(m('10.05'), m('33')).toString()).toBe('6.73');
    expect(offerPrice(m('10.00'), m('100')).toString()).toBe('0.00');
  });
});
