import { describe, expect, it } from 'vitest';

import { createCheckoutSession, readEvent, signPayload, verifyWebhookSignature } from './xpay.js';

const SECRET = 'whsec_test_secret';
const body = Buffer.from('{"id":"evt_1","type":"checkout.session.completed"}');
const now = new Date('2026-12-08T10:00:00Z');
const t = Math.floor(now.getTime() / 1000);

describe('xpay — webhook signature', () => {
  it('accepts t.v1 over the raw bytes, within five minutes', () => {
    const header = `t=${String(t)},v1=${signPayload(body, t, SECRET)}`;
    expect(verifyWebhookSignature(header, body, SECRET, now)).toBe(true);
    expect(verifyWebhookSignature(header, body, SECRET, new Date(now.getTime() + 299_000))).toBe(
      true,
    );
  });
  it('rejects a stale timestamp, a changed body, a wrong key and a malformed header', () => {
    const header = `t=${String(t)},v1=${signPayload(body, t, SECRET)}`;
    expect(verifyWebhookSignature(header, body, SECRET, new Date(now.getTime() + 301_000))).toBe(
      false,
    );
    expect(verifyWebhookSignature(header, Buffer.from(`${body.toString()} `), SECRET, now)).toBe(
      false,
    );
    expect(verifyWebhookSignature(header, body, 'whsec_other', now)).toBe(false);
    expect(verifyWebhookSignature(`v1=${signPayload(body, t, SECRET)}`, body, SECRET, now)).toBe(
      false,
    );
    expect(verifyWebhookSignature(undefined, body, SECRET, now)).toBe(false);
    expect(verifyWebhookSignature(header, undefined, SECRET, now)).toBe(false);
  });
  it('accepts when any of several v1 values matches (secret rotation)', () => {
    const header = `t=${String(t)},v1=${'0'.repeat(64)},v1=${signPayload(body, t, SECRET)}`;
    expect(verifyWebhookSignature(header, body, SECRET, now)).toBe(true);
  });
});

describe('xpay — events', () => {
  const event = (type: string, object: Record<string, unknown>) => ({
    id: 'evt_1',
    type,
    data: { object },
  });
  it('reads a paid completion with our metadata', () => {
    expect(
      readEvent(
        event('checkout.session.completed', {
          id: 'cs_test_1',
          status: 'complete',
          paymentStatus: 'paid',
          amountTotal: 39900,
          currency: 'EGP',
          metadata: { payment_id: 'p1' },
          paymentIntent: { id: 'pi_1' },
        }),
      ),
    ).toEqual({
      type: 'checkout.session.completed',
      sessionId: 'cs_test_1',
      paymentId: 'p1',
      amountCents: 39900,
      currency: 'EGP',
      paymentIntentId: 'pi_1',
      outcome: 'paid',
    });
  });
  it('waits on an unpaid completion and maps the async and expiry events', () => {
    expect(
      readEvent(
        event('checkout.session.completed', {
          id: 'cs',
          status: 'complete',
          paymentStatus: 'unpaid',
        }),
      ).outcome,
    ).toBe('pending');
    expect(readEvent(event('checkout.session.async_payment_succeeded', { id: 'cs' })).outcome).toBe(
      'paid',
    );
    expect(readEvent(event('checkout.session.async_payment_failed', { id: 'cs' })).outcome).toBe(
      'failed',
    );
    expect(readEvent(event('checkout.session.expired', { id: 'cs' })).outcome).toBe('expired');
    expect(readEvent(event('customer.created', {})).outcome).toBe('other');
    expect(readEvent(null).outcome).toBe('other');
  });
});

describe('xpay — checkout session', () => {
  it('creates a hosted session with the secret key and returns its link', async () => {
    let seen: {
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    } | null = null;
    const result = await createCheckoutSession(
      { secretKey: 'sk_test_x', webhookSecret: SECRET, apiBase: 'https://api.xpay.app/' },
      {
        amountCents: 39900,
        currency: 'EGP',
        itemName: '1to1OS Standard (monthly)',
        redirectUrl: 'https://app.test/ar/r?payment=p1',
        metadata: { payment_id: 'p1', company_id: 'c1' },
        customer: { name: 'Mona', email: 'm@x.test', phone: '' },
        locale: 'ar',
      },
      async (url, init) => {
        seen = {
          url,
          headers: init.headers,
          body: JSON.parse(init.body) as Record<string, unknown>,
        };
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'cs_test_9', url: 'https://checkout.xpay.app/c/cs_test_9' }),
        };
      },
    );
    expect(seen!.url).toBe('https://api.xpay.app/checkout/sessions');
    expect(seen!.headers.Authorization).toBe('Bearer sk_test_x');
    expect(seen!.headers['Idempotency-Key']).toBe('p1');
    expect(seen!.body).toMatchObject({
      uiMode: 'hosted',
      lineItems: [{ priceData: { unitAmount: 39900, currency: 'EGP' }, quantity: 1 }],
      afterCompletion: { type: 'redirect', redirect: { url: 'https://app.test/ar/r?payment=p1' } },
      metadata: { payment_id: 'p1', company_id: 'c1' },
      customerDetails: { name: 'Mona', email: 'm@x.test' },
    });
    expect(result).toEqual({
      sessionId: 'cs_test_9',
      checkoutUrl: 'https://checkout.xpay.app/c/cs_test_9',
    });
  });
  it('throws on a refusal or a missing link', async () => {
    const cfg = { secretKey: 'sk_test_x', webhookSecret: SECRET, apiBase: 'https://api.xpay.app' };
    const input = {
      amountCents: 1,
      currency: 'EGP',
      itemName: 'x',
      redirectUrl: 'u',
      metadata: { payment_id: 'p' },
      customer: { name: '', email: '', phone: '' },
      locale: 'en',
    };
    await expect(
      createCheckoutSession(cfg, input, async () => ({
        ok: false,
        status: 401,
        json: async () => ({}),
      })),
    ).rejects.toThrow('401');
    await expect(
      createCheckoutSession(cfg, input, async () => ({
        ok: true,
        status: 200,
        json: async () => ({ id: 'cs' }),
      })),
    ).rejects.toThrow('link');
  });
});
