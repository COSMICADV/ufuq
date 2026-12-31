import { describe, expect, it } from 'vitest';

import { pickBusy } from './bottom-bar';

const item = (path: string) => ({ path, label: path, icon: '' });

describe('pickBusy', () => {
  it('puts the till before the morning page for a shop owner', () => {
    expect(
      pickBusy([item('morning'), item('supermarket'), item('till'), item('sales')], 2).map(
        (i) => i.path,
      ),
    ).toEqual(['till', 'sales']);
  });
  it('leaves out set-up screens', () => {
    expect(
      pickBusy([item('restaurant/menu'), item('restaurant'), item('pos')], 2).map((i) => i.path),
    ).toEqual(['pos']);
  });
  it('gives nothing to a business with none of its own screens', () => {
    expect(pickBusy([], 2)).toEqual([]);
  });
});
