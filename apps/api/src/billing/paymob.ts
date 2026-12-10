/**
 * Paymob (Accept) — the two calls billing needs.
 *
 *   - {@link createIntention}: the Intention API. The server creates the
 *     intention with the secret key; the customer is then sent to Paymob's
 *     Unified Checkout with the public key and the returned client secret.
 *     No card detail ever reaches 1to1OS.
 *   - {@link verifyTransactionHmac}: Paymob signs its "transaction processed"
 *     callback with HMAC-SHA512 over twenty fields of the transaction, in a
 *     fixed order, keyed with the account's HMAC secret. Only a callback that
 *     passes this check may mark a payment paid.
 *
 * The secret key and HMAC secret come from the environment (Railway) and are
 * never logged or returned.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PaymobConfig {
  readonly secretKey: string;
  readonly publicKey: string;
  readonly hmacSecret: string;
  readonly cardIntegrationId: number;
  readonly walletIntegrationId: number | null;
  readonly apiBase: string;
}

export interface IntentionInput {
  /** Amount in piasters. */
  readonly amountCents: number;
  readonly currency: string;
  readonly itemName: string;
  /** Our payment id: Paymob echoes it back as the order's merchant_order_id. */
  readonly reference: string;
  readonly billing: {
    readonly firstName: string;
    readonly lastName: string;
    readonly email: string;
    readonly phone: string;
  };
  readonly notificationUrl: string;
  readonly redirectionUrl: string;
}

export interface IntentionResult {
  readonly intentionId: string;
  readonly orderId: number | null;
  readonly checkoutUrl: string;
}

export class PaymobError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'PaymobError';
  }
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export async function createIntention(
  config: PaymobConfig,
  input: IntentionInput,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<IntentionResult> {
  const base = config.apiBase.replace(/\/$/, '');
  const methods = [
    config.cardIntegrationId,
    ...(config.walletIntegrationId ? [config.walletIntegrationId] : []),
  ];
  const body = {
    amount: input.amountCents,
    currency: input.currency,
    payment_methods: methods,
    items: [{ name: input.itemName.slice(0, 50), amount: input.amountCents, quantity: 1 }],
    billing_data: {
      first_name: input.billing.firstName || 'NA',
      last_name: input.billing.lastName || 'NA',
      email: input.billing.email,
      phone_number: input.billing.phone || 'NA',
    },
    special_reference: input.reference,
    notification_url: input.notificationUrl,
    redirection_url: input.redirectionUrl,
  };
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(`${base}/v1/intention/`, {
      method: 'POST',
      headers: { Authorization: `Token ${config.secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new PaymobError(
      `Paymob unreachable: ${error instanceof Error ? error.name : 'error'}`,
      null,
    );
  }
  if (!response.ok)
    throw new PaymobError(
      `Paymob refused the intention (${String(response.status)})`,
      response.status,
    );
  const data = (await response.json()) as Record<string, unknown>;
  const clientSecret = typeof data.client_secret === 'string' ? data.client_secret : null;
  const id = data.id;
  if (!clientSecret || (typeof id !== 'string' && typeof id !== 'number')) {
    throw new PaymobError('Paymob answered without a client secret', response.status);
  }
  const orderId = typeof data.intention_order_id === 'number' ? data.intention_order_id : null;
  const checkoutUrl =
    `${base}/unifiedcheckout/?publicKey=${encodeURIComponent(config.publicKey)}` +
    `&clientSecret=${encodeURIComponent(clientSecret)}`;
  return { intentionId: String(id), orderId, checkoutUrl };
}

/** The twenty fields Paymob concatenates, in Paymob's order. */
const HMAC_FIELDS = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

function pick(obj: unknown, path: string): unknown {
  let current: unknown = obj;
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint')
    return String(value);
  return '';
}

/** The string Paymob signs for a transaction object. */
export function hmacPayload(transaction: unknown): string {
  return HMAC_FIELDS.map((field) => stringify(pick(transaction, field))).join('');
}

export function signTransaction(transaction: unknown, secret: string): string {
  return createHmac('sha512', secret).update(hmacPayload(transaction)).digest('hex');
}

/** Constant-time check of the `hmac` query parameter against the transaction. */
export function verifyTransactionHmac(
  transaction: unknown,
  given: string,
  secret: string,
): boolean {
  if (!given || !/^[0-9a-f]+$/i.test(given)) return false;
  const expected = Buffer.from(signTransaction(transaction, secret), 'hex');
  const actual = Buffer.from(given.toLowerCase(), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** What billing reads from a verified transaction. */
export interface TransactionFacts {
  readonly transactionId: number | null;
  readonly orderId: number | null;
  readonly reference: string | null;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly integrationId: number | null;
  readonly outcome: 'paid' | 'failed' | 'pending';
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

export function readTransaction(transaction: unknown): TransactionFacts {
  const success = pick(transaction, 'success') === true;
  const pending = pick(transaction, 'pending') === true;
  const refunded = pick(transaction, 'is_refunded') === true;
  const voided = pick(transaction, 'is_voided') === true;
  const outcome = pending ? 'pending' : success && !refunded && !voided ? 'paid' : 'failed';
  const reference =
    pick(transaction, 'order.merchant_order_id') ?? pick(transaction, 'special_reference');
  const pan = stringify(pick(transaction, 'source_data.pan'));
  const brand =
    stringify(pick(transaction, 'source_data.sub_type')) ||
    stringify(pick(transaction, 'source_data.type'));
  const last4 = pan.replace(/\D/g, '').slice(-4);
  return {
    transactionId: num(pick(transaction, 'id')),
    orderId: num(pick(transaction, 'order.id')),
    reference: typeof reference === 'string' ? reference : null,
    amountCents: num(pick(transaction, 'amount_cents')),
    currency:
      typeof pick(transaction, 'currency') === 'string'
        ? (pick(transaction, 'currency') as string)
        : null,
    integrationId: num(pick(transaction, 'integration_id')),
    outcome,
    cardBrand: brand ? brand.slice(0, 30) : null,
    cardLast4: last4.length === 4 ? last4 : null,
  };
}
