import { describe, expect, it } from 'vitest';

import {
  addMonths,
  areaOf,
  chargeFor,
  computeState,
  decideAccess,
  invoiceNumber,
  isFreePlan,
  nextPeriod,
  reminderDue,
} from './billing-rules.js';

const d = (s: string): Date => new Date(s);
const standard = { pricing: 'per_user' as const, monthlyPrice: '399.00', yearlyPrice: '299.00' };

describe('billing rules — prices', () => {
  it('charges per active user, at least one, and twelve months for yearly', () => {
    expect(chargeFor(standard, 'monthly', 5)).toBe(199_500);
    expect(chargeFor(standard, 'yearly', 5)).toBe(299 * 100 * 5 * 12);
    expect(chargeFor(standard, 'monthly', 0)).toBe(39_900);
  });
  it('charges a flat plan once whatever the users', () => {
    expect(
      chargeFor({ pricing: 'flat', monthlyPrice: 1000, yearlyPrice: null }, 'yearly', 40),
    ).toBe(1_200_000);
  });
  it('knows a free plan', () => {
    expect(isFreePlan({ pricing: 'per_user', monthlyPrice: '0', yearlyPrice: '0' })).toBe(true);
    expect(isFreePlan(standard)).toBe(false);
  });
});

describe('billing rules — dates', () => {
  it('adds months clamped to the end of the month', () => {
    expect(addMonths(d('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonths(d('2026-11-15T00:00:00Z'), 12).toISOString()).toBe('2027-11-15T00:00:00.000Z');
  });

  const base = { free: false, graceDays: 7, startedAt: d('2026-11-01T00:00:00Z') };

  it('walks trialing → past_due → locked', () => {
    const s = { ...base, trialEndsAt: d('2026-11-15T00:00:00Z'), paidUntil: null };
    expect(computeState(s, d('2026-11-10T00:00:00Z')).state).toBe('trialing');
    expect(computeState(s, d('2026-11-16T00:00:00Z')).state).toBe('past_due');
    expect(computeState(s, d('2026-11-22T00:00:00Z')).state).toBe('locked');
    expect(computeState(s, d('2026-11-10T00:00:00Z')).lockAt?.toISOString()).toBe(
      '2026-11-22T00:00:00.000Z',
    );
  });
  it('is active once paid past the trial', () => {
    const s = {
      ...base,
      trialEndsAt: d('2026-11-15T00:00:00Z'),
      paidUntil: d('2026-12-15T00:00:00Z'),
    };
    expect(computeState(s, d('2026-11-10T00:00:00Z')).state).toBe('active');
  });
  it('with neither trial nor payment is due from the start', () => {
    expect(
      computeState({ ...base, trialEndsAt: null, paidUntil: null }, d('2026-11-02T00:00:00Z'))
        .state,
    ).toBe('past_due');
  });
  it('never locks a free plan', () => {
    expect(
      computeState(
        { ...base, free: true, trialEndsAt: null, paidUntil: null },
        d('2030-01-01T00:00:00Z'),
      ).state,
    ).toBe('free');
  });
  it('starts the next period where cover ends, or now', () => {
    const now = d('2026-11-10T00:00:00Z');
    expect(
      nextPeriod(
        { trialEndsAt: d('2026-11-15T00:00:00Z'), paidUntil: null },
        'monthly',
        now,
      ).start.toISOString(),
    ).toBe('2026-11-15T00:00:00.000Z');
    const late = nextPeriod(
      { trialEndsAt: null, paidUntil: d('2026-10-01T00:00:00Z') },
      'yearly',
      now,
    );
    expect(late.start.toISOString()).toBe(now.toISOString());
    expect(late.end.toISOString()).toBe('2027-11-10T00:00:00.000Z');
  });
  it('sends each reminder once per due date', () => {
    const s = computeState(
      { ...base, trialEndsAt: null, paidUntil: d('2026-12-01T00:00:00Z') },
      d('2026-11-26T00:00:00Z'),
    );
    expect(
      reminderDue(s, { remindedFor: null, remindedDueFor: null }, d('2026-11-20T00:00:00Z')),
    ).toBe(null);
    expect(
      reminderDue(s, { remindedFor: null, remindedDueFor: null }, d('2026-11-26T00:00:00Z')),
    ).toBe('upcoming');
    expect(
      reminderDue(
        s,
        { remindedFor: d('2026-12-01T00:00:00Z'), remindedDueFor: null },
        d('2026-11-27T00:00:00Z'),
      ),
    ).toBe(null);
    expect(
      reminderDue(
        s,
        { remindedFor: d('2026-12-01T00:00:00Z'), remindedDueFor: null },
        d('2026-12-02T00:00:00Z'),
      ),
    ).toBe('due');
  });
});

describe('billing rules — access', () => {
  it('reads the area after the prefix', () => {
    expect(areaOf('/api/v1/medical/queue?x=1', 'api/v1')).toBe('medical');
    expect(areaOf('/api/v1/billing', 'api/v1')).toBe('billing');
  });
  it('locks everything but sign-in, billing and reading the identity', () => {
    expect(decideAccess('employees', 'GET', 'locked', ['hr'])).toBe('locked');
    expect(decideAccess('billing', 'POST', 'locked', ['hr'])).toBe('allow');
    expect(decideAccess('auth', 'POST', 'locked', ['hr'])).toBe('allow');
    expect(decideAccess('business-identity', 'GET', 'locked', ['hr'])).toBe('allow');
    expect(decideAccess('business-identity', 'PATCH', 'locked', ['hr'])).toBe('locked');
  });
  it('gates the activity modules behind the industry feature', () => {
    expect(decideAccess('medical', 'GET', 'active', ['hr'])).toBe('feature');
    expect(decideAccess('medical', 'GET', 'past_due', ['hr', 'industry'])).toBe('allow');
    expect(decideAccess('employees', 'GET', 'free', ['hr'])).toBe('allow');
  });
  it('numbers invoices from the payment id', () => {
    expect(invoiceNumber('01940000-0000-7000-8000-0000abcdef12', d('2026-11-26T00:00:00Z'))).toBe(
      'INV-2611-ABCDEF12',
    );
  });
});
