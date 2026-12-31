/**
 * The phone's bottom bar (components/product-shell.tsx): which of a business's
 * own screens earn one of its four places.
 */
/** One place in the phone's bottom bar. */
export interface BottomItem {
  readonly path: string;
  readonly label: string;
  readonly icon: string;
  readonly section?: string;
}

/** The screens a business opens most, busiest first: they go in the bottom bar. */
const BUSIEST = [
  'till',
  'pos',
  'gym-desk',
  'queue',
  'orders',
  'kitchen',
  'waiter',
  'pickup',
  'rides',
  'sales',
  'store-day',
  'restaurant-delivery',
  'gym-classes',
  'patients',
  'morning',
  'inventory',
];

export function pickBusy(items: readonly BottomItem[], count: number): BottomItem[] {
  return [...items]
    .filter((item) => BUSIEST.includes(item.path))
    .sort((a, b) => BUSIEST.indexOf(a.path) - BUSIEST.indexOf(b.path))
    .slice(0, count);
}
