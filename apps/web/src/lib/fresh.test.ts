import { describe, expect, it } from 'vitest';

import { ean13Modules, expiryTone, priceTone, zonedInstant } from './fresh';

describe('ean13Modules', () => {
  it('draws 95 modules with guard bars for a valid code', () => {
    const bars = ean13Modules('6221000000010');
    expect(bars).toHaveLength(95);
    expect(bars?.startsWith('101')).toBe(true);
    expect(bars?.endsWith('101')).toBe(true);
    expect(bars?.slice(45, 50)).toBe('01010');
  });

  it('draws nothing for a wrong check digit or another code', () => {
    expect(ean13Modules('6221000000011')).toBeNull();
    expect(ean13Modules('RICE-1')).toBeNull();
  });
});

describe('zonedInstant', () => {
  it('turns a wall-clock time in Cairo into the moment it is', () => {
    expect(zonedInstant('2027-01-15', '08:00', 'Africa/Cairo')).toBe('2027-01-15T06:00:00.000Z');
    expect(zonedInstant('2027-01-15', '08:00', 'UTC')).toBe('2027-01-15T08:00:00.000Z');
  });
});

describe('tones', () => {
  it('shows expired lots and ended prices as warnings', () => {
    expect(expiryTone('expired')).toBe('danger');
    expect(expiryTone('soon')).toBe('warning');
    expect(priceTone('active')).toBe('success');
    expect(priceTone('cancelled')).toBe('cancelled');
  });
});
