import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api-client';
import { whatsappReminder } from './customers';
import { cached, enqueue, flush, isOffline, queued } from './offline';
import { bestFor, discountMinor, localClock, runs } from './promotions';
import type { Promotion } from './promotions';

const promo = (over: Partial<Promotion>): Promotion => ({
  id: 'p',
  name: 'Promo',
  kind: 'percent',
  percent: '10.00',
  amount: null,
  bundle_qty: null,
  bundle_price: null,
  buy_qty: null,
  get_qty: null,
  product_ids: ['rice'],
  branch_ids: [],
  starts_at: '2026-12-01T00:00:00Z',
  ends_at: null,
  days: [],
  time_from: null,
  time_to: null,
  status: 'running',
  ...over,
});

describe('promotions at the till (the same answers as the server)', () => {
  it('takes a percentage, an amount, N for a price, and buy N get M', () => {
    expect(discountMinor(promo({}), 3000n, 4500n)).toBe(1350n);
    expect(discountMinor(promo({ kind: 'amount', amount: '5.00' }), 3000n, 4500n)).toBe(1500n);
    expect(
      discountMinor(
        promo({ kind: 'multibuy', bundle_qty: 3, bundle_price: '120.00' }),
        7000n,
        4500n,
      ),
    ).toBe(3000n);
    expect(discountMinor(promo({ kind: 'buy_get', buy_qty: 2, get_qty: 1 }), 6000n, 4500n)).toBe(
      9000n,
    );
    // N for a price and buy-get need whole units.
    expect(discountMinor(promo({ kind: 'buy_get', buy_qty: 1, get_qty: 1 }), 1500n, 1000n)).toBe(
      0n,
    );
    // Never more than the line.
    expect(discountMinor(promo({ kind: 'amount', amount: '50.00' }), 1000n, 1000n)).toBe(1000n);
  });

  it('picks the promotion that saves the most', () => {
    const best = bestFor(
      [promo({ id: 'a' }), promo({ id: 'b', kind: 'amount', amount: '10.00' })],
      'rice',
      2000n,
      4500n,
    );
    expect(best?.promotion.id).toBe('b');
    expect(best?.discount).toBe(2000n);
    expect(bestFor([promo({})], 'milk', 1000n, 1000n)).toBeNull();
  });

  it('runs only on its days, hours and branches', () => {
    // Monday 21 December 2026, 10:00 in Cairo.
    const at = new Date('2026-12-21T08:00:00Z');
    expect(localClock(at, 'Africa/Cairo')).toEqual({ weekday: 1, time: '10:00' });
    expect(runs(promo({ days: [1] }), 'b1', at, 'Africa/Cairo')).toBe(true);
    expect(runs(promo({ days: [5] }), 'b1', at, 'Africa/Cairo')).toBe(false);
    expect(runs(promo({ time_from: '09:00', time_to: '10:00' }), 'b1', at, 'Africa/Cairo')).toBe(
      false,
    );
    expect(runs(promo({ branch_ids: ['b2'] }), 'b1', at, 'Africa/Cairo')).toBe(false);
    expect(runs(promo({ starts_at: '2026-12-22T00:00:00Z' }), 'b1', at, 'Africa/Cairo')).toBe(
      false,
    );
    expect(runs(promo({ status: 'ended' }), 'b1', at, 'Africa/Cairo')).toBe(false);
  });
});

describe('customers', () => {
  it('builds a WhatsApp reminder link', () => {
    expect(whatsappReminder('201001234567', 'Hi & thanks')).toBe(
      'https://wa.me/201001234567?text=Hi%20%26%20thanks',
    );
  });
});

describe('the offline till', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tells a lost connection from a refusal', () => {
    expect(isOffline(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOffline(new ApiError(503, null))).toBe(true);
    expect(isOffline(new ApiError(422, null))).toBe(false);
  });

  it('keeps a sale once, sends it later, and keeps a refused one aside', async () => {
    const sale = { client_key: 'k1', queued_at: '2026-12-20T10:00:00Z', body: { a: 1 } };
    expect(enqueue('u', sale)).toBe(true);
    expect(enqueue('u', sale)).toBe(true);
    expect(queued('u')).toHaveLength(1);
    enqueue('u', { ...sale, client_key: 'k2' });

    // Still offline: nothing leaves.
    expect(await flush('u', () => Promise.reject(new TypeError('offline')))).toEqual({
      sent: 0,
      left: 2,
      refused: 0,
    });
    // Back online: the first goes, the server refuses the second.
    let calls = 0;
    const result = await flush('u', () => {
      calls += 1;
      return calls === 1
        ? Promise.resolve({})
        : Promise.reject(
            new ApiError(422, {
              code: 'VALIDATION_FAILED',
              message_ar: '',
              message_en: '',
              fields: {},
            }),
          );
    });
    expect(result).toEqual({ sent: 1, left: 0, refused: 1 });
    expect(queued('u')[0]?.error).toBe('VALIDATION_FAILED');
  });

  it('answers from the last copy when there is no connection', async () => {
    expect(await cached('me', () => Promise.resolve({ v: 1 }))).toEqual({ v: 1 });
    expect(await cached('me', () => Promise.reject(new TypeError('offline')))).toEqual({ v: 1 });
    await expect(cached('other', () => Promise.reject(new TypeError('offline')))).rejects.toThrow();
    await expect(cached('me', () => Promise.reject(new ApiError(403, null)))).rejects.toThrow();
  });
});
