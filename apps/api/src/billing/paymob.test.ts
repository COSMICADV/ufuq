import { describe, expect, it } from 'vitest';

import {
  createIntention,
  hmacPayload,
  readTransaction,
  signTransaction,
  verifyTransactionHmac,
} from './paymob.js';

const tx = {
  id: 192036465,
  pending: false,
  amount_cents: 199500,
  success: true,
  is_auth: false,
  is_capture: false,
  is_standalone_payment: true,
  is_voided: false,
  is_refunded: false,
  is_3d_secure: true,
  integration_id: 6078398,
  has_parent_transaction: false,
  order: { id: 217503754, merchant_order_id: '01940000-0000-7000-8000-000000000999' },
  created_at: '2026-11-26T10:00:00.000000',
  currency: 'EGP',
  source_data: { pan: '2346', type: 'card', sub_type: 'MasterCard' },
  error_occured: false,
  owner: 302852,
};

describe('paymob — callback signature', () => {
  it('concatenates the twenty fields in order with lowercase booleans', () => {
    expect(hmacPayload(tx)).toBe(
      '1995002026-11-26T10:00:00.000000EGPfalsefalse1920364656078398truefalsefalsefalsetruefalse217503754302852false2346MasterCardcardtrue',
    );
  });
  it('accepts the right signature and rejects a changed amount or a wrong key', () => {
    const sig = signTransaction(tx, 'secret');
    expect(verifyTransactionHmac(tx, sig, 'secret')).toBe(true);
    expect(verifyTransactionHmac(tx, sig.toUpperCase(), 'secret')).toBe(true);
    expect(verifyTransactionHmac({ ...tx, amount_cents: 100 }, sig, 'secret')).toBe(false);
    expect(verifyTransactionHmac(tx, sig, 'other')).toBe(false);
    expect(verifyTransactionHmac(tx, 'not-hex', 'secret')).toBe(false);
    expect(verifyTransactionHmac(tx, '', 'secret')).toBe(false);
  });
  it('reads the outcome, reference and card', () => {
    expect(readTransaction(tx)).toMatchObject({
      outcome: 'paid',
      reference: '01940000-0000-7000-8000-000000000999',
      amountCents: 199500,
      cardBrand: 'MasterCard',
      cardLast4: '2346',
    });
    expect(readTransaction({ ...tx, success: false }).outcome).toBe('failed');
    expect(readTransaction({ ...tx, pending: true }).outcome).toBe('pending');
    expect(readTransaction({ ...tx, is_refunded: true }).outcome).toBe('failed');
  });
});

describe('paymob — intention', () => {
  it('posts with the secret key and builds the checkout link with the public key', async () => {
    let seen: {
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    } | null = null;
    const result = await createIntention(
      {
        secretKey: 'sk',
        publicKey: 'pk_test',
        hmacSecret: 'h',
        cardIntegrationId: 6078398,
        walletIntegrationId: null,
        apiBase: 'https://accept.paymob.com/',
      },
      {
        amountCents: 39900,
        currency: 'EGP',
        itemName: 'Standard — monthly',
        reference: 'ref-1',
        billing: { firstName: 'Mona', lastName: '', email: 'a@b.test', phone: '' },
        notificationUrl: 'https://app.test/api/v1/billing/paymob/webhook',
        redirectionUrl: 'https://app.test/admin/settings/billing/return',
      },
      async (url, init) => {
        seen = {
          url,
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        };
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: 'pi_test_1', client_secret: 'cs_1', intention_order_id: 55 }),
        };
      },
    );
    expect(seen!.url).toBe('https://accept.paymob.com/v1/intention/');
    expect(seen!.headers.Authorization).toBe('Token sk');
    expect(seen!.body).toMatchObject({
      amount: 39900,
      payment_methods: [6078398],
      special_reference: 'ref-1',
    });
    expect((seen!.body.billing_data as Record<string, string>).last_name).toBe('NA');
    expect(result).toEqual({
      intentionId: 'pi_test_1',
      orderId: 55,
      checkoutUrl: 'https://accept.paymob.com/unifiedcheckout/?publicKey=pk_test&clientSecret=cs_1',
    });
  });
  it('throws on a refusal', async () => {
    await expect(
      createIntention(
        {
          secretKey: 'sk',
          publicKey: 'pk',
          hmacSecret: 'h',
          cardIntegrationId: 1,
          walletIntegrationId: null,
          apiBase: 'https://x.test',
        },
        {
          amountCents: 1,
          currency: 'EGP',
          itemName: 'x',
          reference: 'r',
          billing: { firstName: '', lastName: '', email: 'a@b.c', phone: '' },
          notificationUrl: 'u',
          redirectionUrl: 'u',
        },
        async () => ({ ok: false, status: 401, json: async () => ({}) }),
      ),
    ).rejects.toThrow('401');
  });
});
