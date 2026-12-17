import { describe, expect, it } from 'vitest';

import {
  addToBasket,
  basketTotals,
  findScanned,
  fromMilli,
  fromMinor,
  indexCatalogue,
  lineMinor,
  milli,
  minor,
  searchCatalogue,
  vatMinor,
} from './supermarket';
import type { CatalogueProduct } from './supermarket';

const rice: CatalogueProduct = {
  id: 'rice',
  name_ar: 'أرز',
  name_en: 'Rice 1kg',
  sku: 'RICE-1',
  unit: 'piece',
  price: '45.00',
  sold_by_weight: false,
  order_direct: false,
  barcodes: [
    { code: '6221000000011', pack_quantity: '1' },
    { code: '6221000000028', pack_quantity: '6' },
  ],
};
const tomato: CatalogueProduct = {
  id: 'tomato',
  name_ar: 'طماطم',
  name_en: 'Tomatoes',
  sku: 'TOM-1',
  unit: 'kg',
  price: '12.50',
  sold_by_weight: true,
  order_direct: true,
  barcodes: [],
};

describe('supermarket amounts', () => {
  it('reads and writes money and quantities without floats', () => {
    expect(minor('12.5')).toBe(1250n);
    expect(minor('-3.20')).toBe(-320n);
    expect(fromMinor(-320n)).toBe('-3.20');
    expect(milli('1.235')).toBe(1235n);
    expect(fromMilli(2000n)).toBe('2');
    expect(fromMilli(1230n)).toBe('1.23');
  });

  it('prices a line and finds the VAT as the server does', () => {
    expect(fromMinor(lineMinor(1235n, 1250n))).toBe('15.44');
    expect(fromMinor(vatMinor(11400n, '14.00'))).toBe('14.00');
    expect(fromMinor(vatMinor(1000n, '14.00'))).toBe('1.23');
  });
});

describe('the basket', () => {
  const index = indexCatalogue([rice, tomato]);

  it('finds a barcode (with its pack size) or a SKU', () => {
    expect(findScanned(index, '6221000000028')).toMatchObject({ packMilli: 6000n });
    expect(findScanned(index, 'tom-1')?.product.id).toBe('tomato');
    expect(findScanned(index, '000')).toBeNull();
  });

  it('scanning again grows the line; a pack adds its pieces', () => {
    let lines = addToBasket([], findScanned(index, '6221000000011')!);
    lines = addToBasket(lines, findScanned(index, '6221000000028')!);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.quantity).toBe(7000n);
    lines = addToBasket(lines, { product: tomato, packMilli: 1000n, barcode: null }, 1235n);
    const totals = basketTotals(lines, '14.00');
    expect(fromMinor(totals.total)).toBe('330.44');
    expect(totals.changed).toBe(false);
  });

  it('searches names and SKUs by every word', () => {
    expect(searchCatalogue([rice, tomato], 'rice 1kg').map((p) => p.id)).toEqual(['rice']);
    expect(searchCatalogue([rice, tomato], 'طماطم').map((p) => p.id)).toEqual(['tomato']);
  });
});
