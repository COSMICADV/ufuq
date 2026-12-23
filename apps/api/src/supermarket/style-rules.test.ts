import { describe, expect, it } from 'vitest';

import {
  cleanLabels,
  ean13CheckDigit,
  gridOf,
  storeBarcode,
  variantKey,
  variantName,
  variantSku,
} from './style-rules.js';

describe('style grid', () => {
  it('cleans the owner’s sizes and keeps their order', () => {
    expect(cleanLabels([' S', 'M ', 'L', 'X  L'])).toEqual(['S', 'M', 'L', 'X L']);
    expect(cleanLabels(['M', 'm '])).toBe('duplicate');
    expect(cleanLabels(['M', ' '])).toBe('empty');
    expect(cleanLabels(['x'.repeat(41)])).toBe('too_long');
    expect(cleanLabels(Array.from({ length: 31 }, (_, i) => `S${String(i)}`))).toBe('too_many');
  });

  it('crosses sizes with colours, or keeps one axis', () => {
    expect(gridOf(['S', 'M'], ['Black', 'White'])).toHaveLength(4);
    expect(gridOf(['40', '41'], [])).toEqual([
      { size: '40', colour: null },
      { size: '41', colour: null },
    ]);
    expect(gridOf([], ['Red'])).toEqual([{ size: null, colour: 'Red' }]);
  });

  it('names and codes each variant', () => {
    expect(variantName('Linen shirt', 'M', 'Navy')).toBe('Linen shirt · M · Navy');
    expect(variantName('قميص كتان', 'M', null)).toBe('قميص كتان · M');
    expect(variantSku('LS-01', 'M', 'Navy blue')).toBe('LS-01-M-NAVYBLUE');
    expect(variantSku('LS-01', 'XL', 'أسود')).toBe('LS-01-XL-أسود');
    expect(variantKey('M', 'Navy')).toBe(variantKey('m', 'navy'));
  });

  it('makes valid in-store EAN-13 codes away from the scale prefix', () => {
    expect(ean13CheckDigit('400638133393')).toBe('1');
    const code = storeBarcode('21');
    expect(code).toMatch(/^20\d{11}$/);
    expect(ean13CheckDigit(code.slice(0, 12))).toBe(code[12]);
    expect(storeBarcode('20').startsWith('29')).toBe(true);
  });
});
