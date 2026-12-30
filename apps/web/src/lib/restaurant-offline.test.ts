import { describe, expect, it } from 'vitest';

import type { OrderInput } from './restaurant';
import { needsConnection, offlineBody, offlineOrder, queueKey } from './restaurant-offline';

const input: OrderInput = {
  client_key: 'order-key-1',
  type: 'takeaway',
  notes: 'No onion',
  items: [{ menu_item_id: 'fries', quantity: 2 }],
};
const totals = {
  subtotal: '80.00',
  discount: '0.00',
  service: '0.00',
  tax: '11.20',
  total: '91.20',
  tax_rate: '14.00',
  service_rate: '0.00',
};
const at = new Date('2026-12-30T18:00:00Z');
const order = (more: Partial<OrderInput> = {}) =>
  offlineOrder({
    input: { ...input, ...more },
    label: 'K3',
    takenAt: at,
    branch: { id: 'b', name: 'Dokki' },
    table: null,
    lines: [],
    totals,
    methodName: () => 'Cash',
  });

describe('an order taken without a connection', () => {
  it('is sent with its moment, and with the name on its paper', () => {
    expect(offlineBody(input, 'K3', at)).toMatchObject({
      client_key: 'order-key-1',
      taken_at: '2026-12-30T18:00:00.000Z',
      notes: 'K3 · No onion',
    });
    expect(offlineBody({ ...input, notes: null }, 'K3', at).notes).toBe('K3');
  });

  it('never keeps a PIN on the device, nor spends a stamp card it cannot check', () => {
    expect(needsConnection(input)).toBe(false);
    expect(needsConnection({ ...input, approval: { user_id: 'u', pin: '1234' } })).toBe(true);
    expect(needsConnection({ ...input, redeem_line: 0 })).toBe(true);
  });

  it('prints as a bill until it is paid at the counter', () => {
    expect(order().payment).toMatchObject({ status: 'unpaid', due: '91.20' });
    expect(order({ payments: [{ method_id: 'm', amount: '91.20' }] }).payment).toMatchObject({
      status: 'paid',
      due: '0.00',
    });
  });

  it('belongs to the person who took it', () => {
    expect(queueKey({ employee_id: 'e1', branches: [] })).toBe('restaurant.e1');
    expect(queueKey({ employee_id: null, branches: [{ id: 'b1' } as never] })).toBe(
      'restaurant.owner.b1',
    );
  });
});
