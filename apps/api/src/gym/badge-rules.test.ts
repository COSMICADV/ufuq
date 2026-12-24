import { describe, expect, it } from 'vitest';

import { badgeCode, codeProblem, parseCode, secondsLeft } from './badge-rules.js';

const secret = 'ab'.repeat(32);
const t = Date.UTC(2026, 11, 24, 10, 0, 5);

describe('door badge codes', () => {
  it('are 21 digits that change every 30 seconds', () => {
    const code = badgeCode(42, secret, t);
    expect(code).toMatch(/^7000042\d{14}$/);
    expect(badgeCode(42, secret, t + 20_000)).toBe(code);
    expect(badgeCode(42, secret, t + 30_000)).not.toBe(code);
    expect(secondsLeft(t)).toBe(25);
  });

  it('pass in their window and the one beside it, then expire', () => {
    const parsed = parseCode(`${badgeCode(42, secret, t)}\n`)!;
    expect(parsed.number).toBe(42);
    expect(codeProblem(parsed, secret, t)).toBeNull();
    expect(codeProblem(parsed, secret, t + 35_000)).toBeNull();
    expect(codeProblem(parsed, secret, t + 95_000)).toBe('expired');
    expect(codeProblem(parsed, 'cd'.repeat(32), t)).toBe('invalid');
  });

  it('reads Arabic-Indic digits, and refuses anything else', () => {
    const code = badgeCode(7, secret, t);
    const arabic = code.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    expect(arabic).not.toBe(code);
    expect(parseCode(arabic)?.number).toBe(7);
    expect(parseCode('hello')).toBeNull();
    expect(parseCode('6221000000011')).toBeNull();
  });
});
