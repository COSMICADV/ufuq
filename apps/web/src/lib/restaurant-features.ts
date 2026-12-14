/**
 * 1to1OS Restaurants & Cafés — what the public page lists, section by section.
 *
 * Follows the approved information architecture (V2): eight sections around
 * one dashboard. Every item is either available in the product today or
 * marked `soon`, so the page never promises a feature a customer cannot use.
 * When a feature ships, remove its `soon` flag here; nothing else changes.
 * Words come from the catalogue (`restaurants.section.{key}.*`).
 */

export const RESTAURANT_SECTION_KEYS = [
  'menu',
  'operations',
  'crm',
  'inventory',
  'team',
  'finance',
  'system',
  'reports',
] as const;
export type RestaurantSectionKey = (typeof RESTAURANT_SECTION_KEYS)[number];

export interface RestaurantFeature {
  readonly key: string;
  /** Not in the product yet: shown with a "Soon" tag. */
  readonly soon?: true;
}

export interface RestaurantSection {
  readonly key: RestaurantSectionKey;
  readonly items: readonly RestaurantFeature[];
}

export const RESTAURANT_SECTIONS: readonly RestaurantSection[] = [
  {
    key: 'menu',
    items: [
      { key: 'items' },
      { key: 'categories' },
      { key: 'sizes' },
      { key: 'prices' },
      { key: 'recipes' },
      { key: 'qr' },
    ],
  },
  {
    key: 'operations',
    items: [
      { key: 'pos' },
      { key: 'tables' },
      { key: 'orders' },
      { key: 'kds' },
      { key: 'delivery' },
      { key: 'reservations', soon: true },
      { key: 'shifts', soon: true },
    ],
  },
  {
    key: 'crm',
    items: [
      { key: 'reviews' },
      { key: 'customers', soon: true },
      { key: 'loyalty', soon: true },
      { key: 'discounts', soon: true },
      { key: 'coupons', soon: true },
      { key: 'promotions', soon: true },
    ],
  },
  {
    key: 'inventory',
    items: [
      { key: 'warehouses' },
      { key: 'materials' },
      { key: 'units' },
      { key: 'suppliers' },
      { key: 'transfers' },
      { key: 'consumption' },
      { key: 'purchases', soon: true },
      { key: 'counts', soon: true },
      { key: 'waste', soon: true },
    ],
  },
  {
    key: 'team',
    items: [
      { key: 'employees' },
      { key: 'attendance' },
      { key: 'schedules' },
      { key: 'tasks' },
      { key: 'goals' },
      { key: 'requests' },
      { key: 'leave' },
      { key: 'payroll' },
    ],
  },
  {
    key: 'finance',
    items: [
      { key: 'treasury', soon: true },
      { key: 'revenue', soon: true },
      { key: 'expenses', soon: true },
      { key: 'accounts', soon: true },
      { key: 'supplierAccounts', soon: true },
      { key: 'pnl', soon: true },
    ],
  },
  {
    key: 'system',
    items: [
      { key: 'branches' },
      { key: 'users' },
      { key: 'roles' },
      { key: 'notifications' },
      { key: 'audit' },
      { key: 'settings' },
      { key: 'payments', soon: true },
      { key: 'devices', soon: true },
    ],
  },
  {
    key: 'reports',
    items: [
      { key: 'stock' },
      { key: 'movements' },
      { key: 'employees' },
      { key: 'payroll' },
      { key: 'sales', soon: true },
      { key: 'branches', soon: true },
      { key: 'products', soon: true },
      { key: 'profit', soon: true },
    ],
  },
];

/** How one order moves through the system, start to finish. */
export const RESTAURANT_FLOW = [
  'qr',
  'pos',
  'orders',
  'kds',
  'stock',
  'finance',
  'reports',
] as const;

/** The strip under the sections; `soon` as above. */
export const RESTAURANT_HIGHLIGHTS: readonly RestaurantFeature[] = [
  { key: 'devices' },
  { key: 'recipes' },
  { key: 'qr' },
  { key: 'cloud' },
  { key: 'offline', soon: true },
];

export function sectionIsSoon(section: RestaurantSection): boolean {
  return section.items.every((item) => item.soon === true);
}
