/**
 * XPay (Egypt) — the two calls billing needs.
 *
 *   - {@link createCheckoutSession}: a hosted Checkout Session. The server
 *     creates it with the secret key; the customer is redirected to the
 *     session's `url` on XPay's page. No card detail reaches 1to1OS.
 *   - {@link verifyWebhookSignature}: every webhook carries
 *     `XPay-Signature: t=<unix seconds>,v1=<hex>`, where v1 is
 *     HMAC-SHA256(endpoint secret, `${t}.${raw body}`). Only a delivery that
 *     passes this check, inside a five-minute window, may change a payment.
 *
 * The secret key and signing secret come from the environment and are never
 * logged or returned.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface XpayConfig {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly apiBase: string;
}

export interface SessionInput {
  /** Amount in piasters. */
  readonly amountCents: number;
  readonly currency: string;
  readonly itemName: string;
  readonly redirectUrl: string;
  /** Carried back on every webhook as data.object.metadata. */
  readonly metadata: Readonly<Record<string, string>>;
  readonly customer: { readonly name: string; readonly email: string; readonly phone: string };
  readonly locale: string;
}

export interface SessionResult {
  readonly sessionId: string;
  readonly checkoutUrl: string;
}

export class XpayError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'XpayError';
  }
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export async function createCheckoutSession(
  config: XpayConfig,
  input: SessionInput,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<SessionResult> {
  const base = config.apiBase.replace(/\/$/, '');
  const body = {
    uiMode: 'hosted',
    locale: input.locale,
    lineItems: [
      {
        priceData: {
          unitAmount: input.amountCents,
          currency: input.currency,
          productData: { name: input.itemName.slice(0, 120) },
        },
        quantity: 1,
      },
    ],
    afterCompletion: { type: 'redirect', redirect: { url: input.redirectUrl } },
    metadata: input.metadata,
    ...(input.customer.email
      ? {
          customerDetails: {
            ...(input.customer.name ? { name: input.customer.name } : {}),
            email: input.customer.email,
            ...(input.customer.phone ? { phone: input.customer.phone } : {}),
          },
        }
      : {}),
  };
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(`${base}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.secretKey}`,
        'Content-Type': 'application/json',
        // One session per payment row, even if the request is retried.
        'Idempotency-Key': input.metadata.payment_id ?? '',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new XpayError(`XPay unreachable: ${error instanceof Error ? error.name : 'error'}`, null);
  }
  if (!response.ok)
    throw new XpayError(`XPay refused the session (${String(response.status)})`, response.status);
  const data = (await response.json()) as Record<string, unknown>;
  if (
    typeof data.id !== 'string' ||
    typeof data.url !== 'string' ||
    !/^https:\/\//.test(data.url)
  ) {
    throw new XpayError('XPay answered without a session link', response.status);
  }
  return { sessionId: data.id, checkoutUrl: data.url };
}

/** The tolerance XPay documents for the signature timestamp. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function signPayload(rawBody: string | Buffer, timestamp: number, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(rawBody)
    .digest('hex');
}

/** Checks `XPay-Signature` against the raw request bytes; false on anything malformed, stale or wrong. */
export function verifyWebhookSignature(
  header: string | undefined,
  rawBody: Buffer | undefined,
  secret: string,
  now: Date = new Date(),
): boolean {
  if (!header || !rawBody) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=', 2);
    if (key === 't' && value && /^\d+$/.test(value)) timestamp = Number(value);
    if (key === 'v1' && value && /^[0-9a-f]+$/i.test(value)) signatures.push(value.toLowerCase());
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(now.getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signPayload(rawBody, timestamp, secret), 'hex');
  return signatures.some((sig) => {
    const actual = Buffer.from(sig, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

/** What billing reads from a verified event. */
export interface EventFacts {
  readonly type: string;
  readonly sessionId: string | null;
  readonly paymentId: string | null;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly paymentIntentId: string | null;
  /** What the event means for our payment row. */
  readonly outcome: 'paid' | 'failed' | 'expired' | 'pending' | 'other';
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function readEvent(event: unknown): EventFacts {
  const e = (typeof event === 'object' && event !== null ? event : {}) as Record<string, unknown>;
  const type = str(e.type) ?? '';
  const data = (typeof e.data === 'object' && e.data !== null ? e.data : {}) as Record<
    string,
    unknown
  >;
  const object = (
    typeof data.object === 'object' && data.object !== null ? data.object : {}
  ) as Record<string, unknown>;
  const metadata = (
    typeof object.metadata === 'object' && object.metadata !== null ? object.metadata : {}
  ) as Record<string, unknown>;
  const intent = object.paymentIntent;
  const paymentIntentId =
    str(object.paymentIntentId) ??
    str(intent) ??
    (typeof intent === 'object' && intent !== null
      ? str((intent as Record<string, unknown>).id)
      : null);
  const amount = object.amountTotal;
  let outcome: EventFacts['outcome'] = 'other';
  if (type === 'checkout.session.completed') {
    outcome =
      object.paymentStatus === 'paid' ||
      (object.paymentStatus === undefined && object.status === 'complete')
        ? 'paid'
        : 'pending';
  } else if (type === 'checkout.session.async_payment_succeeded') outcome = 'paid';
  else if (type === 'checkout.session.async_payment_failed') outcome = 'failed';
  else if (type === 'checkout.session.expired') outcome = 'expired';
  return {
    type,
    sessionId: str(object.id),
    paymentId: str(metadata.payment_id),
    amountCents: typeof amount === 'number' && Number.isInteger(amount) ? amount : null,
    currency: str(object.currency),
    paymentIntentId,
    outcome,
  };
}
