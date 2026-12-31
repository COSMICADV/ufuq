import { describe, expect, it } from 'vitest';

import { shouldOffer } from './install-app';

const DAY = 24 * 60 * 60 * 1000;

describe('shouldOffer', () => {
  it('offers on a phone that has not installed the app', () => {
    expect(shouldOffer(100 * DAY, null, false, true)).toBe(true);
  });
  it('never offers once installed, or on a computer', () => {
    expect(shouldOffer(100 * DAY, null, true, true)).toBe(false);
    expect(shouldOffer(100 * DAY, null, false, false)).toBe(false);
  });
  it('keeps quiet for two weeks after "Not now"', () => {
    expect(shouldOffer(100 * DAY, String(95 * DAY), false, true)).toBe(false);
    expect(shouldOffer(100 * DAY, String(80 * DAY), false, true)).toBe(true);
  });
});
