/**
 * 1to1OS Business — gyms: the code a member or staff badge shows at the door.
 *
 * The code is digits only — a scanner types what it reads as keystrokes, and
 * on an Arabic keyboard letters would come out changed — and it changes every
 * 30 seconds, signed with the badge's secret, so a screenshot shared with
 * someone else stops working within a minute:
 *
 *     7 · badge number (6) · window (6) · signature (8)   = 21 digits
 *
 * The window is the 30-second period since 1970, its last six digits; the door
 * accepts the current window and the one on either side (a clock a little off,
 * a code read just as it turned).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const CODE_LEAD = '7';
export const WINDOW_SECONDS = 30;
const WRAP = 1_000_000;

export function windowOf(nowMs: number): number {
  return Math.floor(nowMs / 1000 / WINDOW_SECONDS);
}

function signature(secret: string, number: number, window: number): string {
  const mac = createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(`${String(number)}.${String(window % WRAP)}`)
    .digest();
  return (mac.readBigUInt64BE(0) % 100_000_000n).toString().padStart(8, '0');
}

/** The code a badge shows now. */
export function badgeCode(number: number, secret: string, nowMs: number): string {
  const window = windowOf(nowMs);
  return (
    CODE_LEAD +
    String(number).padStart(6, '0') +
    String(window % WRAP).padStart(6, '0') +
    signature(secret, number, window)
  );
}

/** Seconds until the code shown now changes. */
export function secondsLeft(nowMs: number): number {
  return WINDOW_SECONDS - (Math.floor(nowMs / 1000) % WINDOW_SECONDS);
}

/** What a scanned text says: the badge number, or null when it is no badge code at all. */
export function parseCode(
  text: string,
): { readonly number: number; readonly window: number; readonly sig: string } | null {
  // Scanners add a newline; some keyboards send Arabic-Indic digits.
  const digits = text
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (!/^7\d{20}$/.test(digits)) return null;
  const number = Number(digits.slice(1, 7));
  if (number < 1) return null;
  return { number, window: Number(digits.slice(7, 13)), sig: digits.slice(13) };
}

/** Whether a parsed code was signed by this badge in the current window or one beside it. */
export function codeProblem(
  parsed: { readonly number: number; readonly window: number; readonly sig: string },
  secret: string,
  nowMs: number,
): 'expired' | 'invalid' | null {
  const now = windowOf(nowMs);
  for (const w of [now - 1, now, now + 1]) {
    if (w % WRAP !== parsed.window) continue;
    const good = Buffer.from(signature(secret, parsed.number, w));
    return timingSafeEqual(good, Buffer.from(parsed.sig)) ? null : 'invalid';
  }
  // Signed by this badge in an older window: a screenshot or a stale screen.
  for (let back = 2; back <= 2 * 60 * 24; back += 1) {
    const w = now - back;
    if (w % WRAP === parsed.window) {
      const good = Buffer.from(signature(secret, parsed.number, w));
      return timingSafeEqual(good, Buffer.from(parsed.sig)) ? 'expired' : 'invalid';
    }
  }
  return 'invalid';
}
