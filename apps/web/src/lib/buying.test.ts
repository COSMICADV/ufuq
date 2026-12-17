import { describe, expect, it } from 'vitest';

import { ApiError } from './api-client';
import { buyingProblemKey, isOpen } from './buying';

const failure = (fields: Record<string, string[]>): ApiError =>
  new ApiError(422, { code: 'VALIDATION_FAILED', message_ar: '', message_en: '', fields });

describe('buyingProblemKey', () => {
  it('names the purchasing problems the till messages do not cover', () => {
    expect(buyingProblemKey(failure({ reference: ['already_taken'] }))).toBe(
      'supermarket.buying.problem_reference',
    );
    expect(buyingProblemKey(failure({ lines: ['duplicate'] }))).toBe(
      'supermarket.buying.problem_duplicate',
    );
    expect(buyingProblemKey(failure({ 'lines.1.quantity': ['too_large'] }))).toBe(
      'supermarket.buying.problem_too_many',
    );
  });

  it('leaves everything else to the shared supermarket messages', () => {
    expect(buyingProblemKey(failure({ 'lines.0.quantity': ['whole'] }))).toBeNull();
    expect(buyingProblemKey(new Error('offline'))).toBeNull();
  });
});

describe('isOpen', () => {
  it('is open until it is received, closed or cancelled', () => {
    expect(isOpen('approved')).toBe(true);
    expect(isOpen('partially_received')).toBe(true);
    expect(isOpen('received')).toBe(false);
    expect(isOpen('cancelled')).toBe(false);
  });
});
