/**
 * The cafe, phase 3: the stamp card's rules, kept free of the database so
 * they can be tested on their own.
 *
 *   - Each unit of a qualifying item on a paid order with a customer earns
 *     one stamp. The unit given free by a full card earns none.
 *   - A full card (stamps ≥ the number needed) gives one unit of a
 *     qualifying item free; using it takes off exactly the number needed,
 *     so stamps beyond it carry over.
 *   - A cancelled order gives back what it took: the stamps it earned come
 *     off (never below zero) and the stamps it used come back.
 */

export const STAMPS_MIN = 2;
export const STAMPS_MAX = 50;

export interface StampLine {
  readonly qualifies: boolean;
  readonly quantity: number;
}

/** Stamps an order earns: its qualifying units, less the one given free. */
export function stampsEarned(lines: readonly StampLine[], freeUnits: number): number {
  const units = lines.reduce((sum, l) => (l.qualifies ? sum + l.quantity : sum), 0);
  return Math.max(0, units - freeUnits);
}

/** Whether a card can give a free item now. */
export function cardIsFull(stamps: number, needed: number): boolean {
  return needed >= STAMPS_MIN && stamps >= needed;
}

/**
 * The change a cancelled order makes to its card: the opposite of what it
 * earned and used. `entries` are the order's own (earn positive, redeem
 * negative).
 */
export function giveBackOf(entries: readonly { kind: string; stamps: number }[]): number {
  if (entries.some((e) => e.kind === 'cancel')) return 0;
  const moved = entries
    .filter((e) => e.kind === 'earn' || e.kind === 'redeem')
    .reduce((sum, e) => sum + e.stamps, 0);
  return -moved;
}

/** A card after a change: never below zero. */
export function stampsAfter(stamps: number, change: number): number {
  return Math.max(0, stamps + change);
}

/** Why a free item cannot be given on this line; null when it can. */
export function rewardProblem(input: {
  readonly hasCustomer: boolean;
  readonly programActive: boolean;
  readonly lineExists: boolean;
  readonly lineQualifies: boolean;
  readonly stamps: number;
  readonly needed: number;
}): 'required' | 'not_allowed' | 'invalid' | 'too_few' | null {
  if (!input.hasCustomer) return 'required';
  if (!input.programActive) return 'not_allowed';
  if (!input.lineExists) return 'invalid';
  if (!input.lineQualifies) return 'not_allowed';
  if (!cardIsFull(input.stamps, input.needed)) return 'too_few';
  return null;
}
