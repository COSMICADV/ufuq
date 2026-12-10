import { describe, expect, it } from 'vitest';

import { bannerFor, sectionAllowed, yearlySaving } from './billing';
import type { BillingStatus } from './billing';

const base: BillingStatus = {
  billed: true,
  state: 'active',
  can_manage: true,
  timezone: 'Africa/Cairo',
  features: ['hr'],
};

describe('billing helpers', () => {
  it('computes the yearly saving in whole percent', () => {
    expect(yearlySaving({ monthly_price: '399.00', yearly_price: '299.00' })).toBe(25);
    expect(yearlySaving({ monthly_price: '749.00', yearly_price: '599.00' })).toBe(20);
    expect(yearlySaving({ monthly_price: '0.00', yearly_price: '0.00' })).toBe(0);
    expect(yearlySaving({ monthly_price: '100.00', yearly_price: null })).toBe(0);
  });
  it('hides activity sections only on a billed plan without them', () => {
    expect(sectionAllowed(null, 'warehouse')).toBe(true);
    expect(sectionAllowed({ ...base, billed: false }, 'patients')).toBe(true);
    expect(sectionAllowed(base, 'patients')).toBe(false);
    expect(sectionAllowed(base, 'employees')).toBe(true);
    expect(sectionAllowed({ ...base, features: ['hr', 'industry'] }, 'queue')).toBe(true);
  });
  it('shows the trial strip only in the last week, and always when overdue', () => {
    const now = new Date('2026-11-26T00:00:00Z');
    expect(bannerFor({ ...base, state: 'trialing', due_at: '2026-12-20T00:00:00Z' }, now)).toBe(
      null,
    );
    expect(bannerFor({ ...base, state: 'trialing', due_at: '2026-12-01T00:00:00Z' }, now)).toBe(
      'trial',
    );
    expect(bannerFor({ ...base, state: 'past_due' }, now)).toBe('due');
    expect(bannerFor({ ...base, billed: false, state: null }, now)).toBe(null);
  });
});
