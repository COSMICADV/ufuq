import { LOCALES } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { describe, expect, it } from 'vitest';

import { directionStyle, nextLocale } from './direction';

describe('directionStyle', () => {
  it('lays Arabic out right to left', () => {
    expect(directionStyle('ar')).toEqual({ direction: 'rtl', writingDirection: 'rtl' });
  });

  it('lays English out left to right', () => {
    expect(directionStyle('en')).toEqual({ direction: 'ltr', writingDirection: 'ltr' });
  });

  it('never leaves direction unset for a supported locale', () => {
    for (const locale of LOCALES) {
      expect(['rtl', 'ltr']).toContain(directionStyle(locale).direction);
    }
  });
});

describe('nextLocale', () => {
  it('cycles through every locale and returns to the first', () => {
    let locale: Locale = LOCALES[0];
    const seen: Locale[] = [locale];
    for (let i = 1; i < LOCALES.length; i += 1) {
      locale = nextLocale(locale, LOCALES);
      seen.push(locale);
    }
    expect(seen).toEqual([...LOCALES]);
    expect(nextLocale(locale, LOCALES)).toBe(LOCALES[0]);
  });
});
