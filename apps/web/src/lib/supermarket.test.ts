import { describe, expect, it } from 'vitest';

import {
  sizeGrid,
  splitLabels,
  tillHits,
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
  labelWeight,
  parseScaleLabel,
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
  base_price: '45.00',
  price_source: 'base',
  sold_by_weight: false,
  order_direct: false,
  scale_code: null,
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
  base_price: '12.50',
  price_source: 'base',
  sold_by_weight: true,
  order_direct: true,
  scale_code: '00042',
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

describe('scale labels', () => {
  it('reads a label only with the right prefix and check digit', () => {
    expect(parseScaleLabel('2200042012506', '22')).toEqual({
      scaleCode: '00042',
      priceMinor: 1250n,
    });
    expect(parseScaleLabel('2200042012506', '21')).toBeNull();
    expect(parseScaleLabel('2200042012505', '22')).toBeNull();
  });

  it('works out the weight as the server does', () => {
    expect(labelWeight(1518n, 4730n)).toEqual({ milli: 321n, matches: true });
    expect(labelWeight(1253n, 25000n)).toEqual({ milli: 50n, matches: false });
  });

  it('finds a label by its scale code; the line charges the label price', () => {
    const index = indexCatalogue([rice, tomato]);
    const found = findScanned(index, '2200042012506', '22');
    expect(found).toMatchObject({ packMilli: 1000n, label: { price: '12.50', matches: true } });
    const basket = addToBasket(addToBasket([], found!), found!);
    expect(basket).toHaveLength(2);
    expect(basketTotals(basket, '0.00').total).toBe(2500n);
  });
});

describe('clothing at the till', () => {
  const base = {
    sku: 'x',
    unit: 'piece',
    base_price: '350.00',
    price_source: 'base' as const,
    sold_by_weight: false,
    order_direct: false,
    scale_code: null,
    barcodes: [],
  };
  const style = (size: string, colour: string | null) => ({
    id: 'ls',
    name_ar: 'قميص',
    name_en: 'Linen shirt',
    size,
    colour,
    sizes: ['S', 'M', 'L'],
    colours: ['Navy', 'White'],
  });
  const v = (size: string, colour: string, price = '350.00') => ({
    ...base,
    id: `${size}-${colour}`,
    name_ar: `قميص · ${size} · ${colour}`,
    name_en: `Linen shirt · ${size} · ${colour}`,
    sku: `LS-${size}-${colour}`.toUpperCase(),
    price,
    style: style(size, colour),
  });
  const rice = {
    ...base,
    id: 'rice',
    name_ar: 'أرز',
    name_en: 'Rice',
    price: '45.00',
    style: null,
  };
  const all = [v('L', 'White', '380.00'), v('M', 'Navy'), v('S', 'Navy'), v('M', 'White'), rice];

  it('folds the sizes of a style into one hit, and keeps a named size whole', () => {
    const hits = tillHits(all, 'linen');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'style', id: 'ls' });
    expect(hits[0]?.kind === 'style' ? hits[0].variants : []).toHaveLength(4);
    expect(tillHits(all, 'LS-M-NAVY')).toEqual([{ kind: 'product', product: all[1] }]);
    expect(tillHits(all, 'rice')).toEqual([{ kind: 'product', product: rice }]);
  });

  it('lays the sizes out in the owner’s order', () => {
    const grid = sizeGrid(all.slice(0, 4));
    expect(grid.sizes).toEqual(['S', 'M', 'L']);
    expect(grid.colours).toEqual(['Navy', 'White']);
    expect(grid.at('L', 'White')?.price).toBe('380.00');
    expect(grid.at('S', 'White')).toBeUndefined();
  });

  it('reads sizes typed with commas, Arabic commas or lines', () => {
    expect(splitLabels('S, M ,L')).toEqual(['S', 'M', 'L']);
    expect(splitLabels('أحمر، أزرق\nأسود')).toEqual(['أحمر', 'أزرق', 'أسود']);
  });
});
