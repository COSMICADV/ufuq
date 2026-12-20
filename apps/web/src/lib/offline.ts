/**
 * The offline till. A sale the till cannot send is kept in this browser
 * (per person) with the moment it was made and what it charged, and sent
 * when the connection returns; the server keeps it as charged and marks any
 * difference for review. What the till needs to keep selling (the product
 * list, promotions, the open till) is kept too, so a reload without a
 * connection still opens it. Browser storage can be missing or full: every
 * use is guarded, and nothing here ever throws.
 */

import { ApiError } from './api-client';

export interface QueuedSale {
  readonly client_key: string;
  readonly queued_at: string;
  readonly body: Record<string, unknown>;
  /** Refused by the server (not a lost connection): kept for a supervisor to see. */
  readonly error?: string;
}

const QUEUE = 'ufuq.till.queue.';
const CACHE = 'ufuq.till.cache.';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** True for a failure that means "no connection" rather than "the server said no". */
export function isOffline(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 0 || error.status >= 502;
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name !== 'AbortError')
  );
}

export function queued(userId: string): QueuedSale[] {
  return read<QueuedSale[]>(QUEUE + userId, []);
}

export function enqueue(userId: string, sale: QueuedSale): boolean {
  return write(QUEUE + userId, [
    ...queued(userId).filter((s) => s.client_key !== sale.client_key),
    sale,
  ]);
}

/**
 * Send what is waiting, oldest first. A sale the server takes (or already
 * had) leaves the queue; one it refuses stays with its error; a lost
 * connection stops the round.
 */
export async function flush(
  userId: string,
  send: (body: Record<string, unknown>) => Promise<unknown>,
): Promise<{ sent: number; left: number; refused: number }> {
  let sent = 0;
  for (const sale of queued(userId).filter((s) => !s.error)) {
    try {
      await send(sale.body);
      write(
        QUEUE + userId,
        queued(userId).filter((s) => s.client_key !== sale.client_key),
      );
      sent += 1;
    } catch (error) {
      if (isOffline(error)) break;
      const message = error instanceof ApiError ? error.code : 'failed';
      write(
        QUEUE + userId,
        queued(userId).map((s) =>
          s.client_key === sale.client_key ? { ...s, error: message } : s,
        ),
      );
    }
  }
  const left = queued(userId);
  return {
    sent,
    left: left.filter((s) => !s.error).length,
    refused: left.filter((s) => s.error).length,
  };
}

/** Drop a refused sale once someone has dealt with it. */
export function discard(userId: string, clientKey: string): void {
  write(
    QUEUE + userId,
    queued(userId).filter((s) => s.client_key !== clientKey),
  );
}

/**
 * Load through the network, keeping the answer; without a connection, the
 * last answer kept (or the failure, when there is none).
 */
export async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  try {
    const value = await load();
    write(CACHE + key, value);
    return value;
  } catch (error) {
    if (!isOffline(error)) throw error;
    const kept = read<T | null>(CACHE + key, null);
    if (kept === null) throw error;
    return kept;
  }
}
