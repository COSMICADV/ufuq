/**
 * 1to1OS Business — clothing stores: one product in sizes and colours.
 *
 * Pure rules for a style's grid: cleaning the owner's sizes and colours,
 * naming and coding each variant, and the store's own barcodes.
 */

/** At most this many sizes, colours, and variants in all, per style. */
export const STYLE_MAX_VALUES = 30;
export const STYLE_MAX_VARIANTS = 300;
export const STYLE_LABEL_MAX = 40;

export type GridProblem = 'empty' | 'duplicate' | 'too_long' | 'too_many';

/**
 * The owner's list, trimmed, in their order. Two values that differ only in
 * case or spaces are the same size ("m" and "M ").
 */
export function cleanLabels(values: readonly string[]): string[] | GridProblem {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = raw.replace(/\s+/g, ' ').trim();
    if (!value) return 'empty';
    if (value.length > STYLE_LABEL_MAX) return 'too_long';
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) return 'duplicate';
    seen.add(key);
    out.push(value);
  }
  if (out.length > STYLE_MAX_VALUES) return 'too_many';
  return out;
}

/** Every size with every colour; a style with only sizes (or only colours) has one axis. */
export function gridOf(
  sizes: readonly string[],
  colours: readonly string[],
): { size: string | null; colour: string | null }[] {
  const s: (string | null)[] = sizes.length ? [...sizes] : [null];
  const c: (string | null)[] = colours.length ? [...colours] : [null];
  return s.flatMap((size) => c.map((colour) => ({ size, colour })));
}

/** The key a variant is found by, case and spaces aside. */
export function variantKey(size: string | null, colour: string | null): string {
  return `${(size ?? '').toLocaleLowerCase()}|${(colour ?? '').toLocaleLowerCase()}`;
}

/** "Linen shirt · M · Navy" — what the till, the receipt and the shelves show. */
export function variantName(style: string, size: string | null, colour: string | null): string {
  return [style, size, colour].filter(Boolean).join(' · ').slice(0, 200);
}

/** "LS-01-M-NAVY": the style's SKU and the variant's labels, in letters and digits. */
export function variantSku(styleSku: string, size: string | null, colour: string | null): string {
  const part = (v: string | null): string =>
    v
      ? v
          .normalize('NFKC')
          .replace(/[^\p{L}\p{N}]+/gu, '')
          .toUpperCase()
          .slice(0, 10)
      : '';
  return [styleSku, part(size), part(colour)].filter(Boolean).join('-').slice(0, 50);
}

/** The EAN-13 check digit of twelve digits. */
export function ean13CheckDigit(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/**
 * A barcode for the store's own labels: an EAN-13 in the in-store range
 * (prefix 20–29). The scale's prefix is left to the scale.
 */
export function storeBarcode(scalePrefix: string, random: () => number = Math.random): string {
  const prefix = scalePrefix === '20' ? '29' : '20';
  let body = prefix;
  while (body.length < 12) body += String(Math.floor(random() * 10));
  return body + ean13CheckDigit(body);
}
