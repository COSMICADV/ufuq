/** Supermarket e-receipts to the tax authority: the owner's settings and the receipt list. */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';

export interface EtaPos {
  readonly branch_id: string;
  readonly branch_name: string;
  readonly configured: boolean;
  readonly branch_code: string | null;
  readonly governate: string | null;
  readonly region_city: string | null;
  readonly street: string | null;
  readonly building_number: string | null;
  readonly device_serial: string | null;
  readonly os_version: string | null;
  readonly model_framework: string | null;
  readonly has_key: boolean;
}

export interface EtaSettings {
  readonly enabled: boolean;
  readonly environment: 'preprod' | 'production';
  readonly rin: string | null;
  readonly trade_name: string | null;
  readonly activity_code: string | null;
  readonly item_type: 'EGS' | 'GS1';
  readonly default_item_code: string | null;
  readonly client_id: string | null;
  readonly has_secret: boolean;
  readonly pos: readonly EtaPos[];
  readonly counts: Readonly<Record<string, number>>;
}

export type EtaStatus = 'queued' | 'submitted' | 'valid' | 'invalid' | 'failed';

export interface EtaReceipt {
  readonly id: string;
  /** The store sale, or the restaurant order, it reports: one of the two. */
  readonly sale_id: string | null;
  readonly order_id?: string | null;
  readonly branch: string;
  readonly type: 's' | 'r';
  readonly receipt_number: string;
  readonly uuid: string;
  readonly status: EtaStatus;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly submitted_at: string | null;
}

const BASE = '/supermarket/e-receipts';

export function loadEta(locale: Locale, signal?: AbortSignal): Promise<EtaSettings> {
  return fetchOne<EtaSettings>(`${BASE}/settings`, { locale, ...(signal ? { signal } : {}) });
}

export function saveEta(
  locale: Locale,
  body: Partial<Omit<EtaSettings, 'pos' | 'counts' | 'has_secret'>> & {
    readonly client_secret?: string;
  },
): Promise<EtaSettings> {
  return fetchOne<EtaSettings>(`${BASE}/settings`, { locale, method: 'PATCH', body });
}

export function savePos(
  locale: Locale,
  branchId: string,
  body: {
    readonly branch_code: string;
    readonly governate: string;
    readonly region_city: string;
    readonly street: string;
    readonly building_number: string;
    readonly device_serial: string;
    readonly os_version?: string;
    readonly model_framework?: string;
    readonly pre_shared_key?: string;
  },
): Promise<EtaSettings> {
  return fetchOne<EtaSettings>(`${BASE}/pos/${branchId}`, { locale, method: 'PUT', body });
}

export function loadEtaReceipts(
  locale: Locale,
  status: EtaStatus | '',
  signal?: AbortSignal,
): Promise<EtaReceipt[]> {
  return fetchOne<EtaReceipt[]>(`${BASE}/receipts`, {
    locale,
    query: status ? { status } : {},
    ...(signal ? { signal } : {}),
  });
}

export function retryEta(locale: Locale, id: string): Promise<EtaSettings> {
  return fetchOne<EtaSettings>(`${BASE}/receipts/${id}/retry`, { locale, method: 'POST' });
}

export function etaTone(status: EtaStatus): 'success' | 'info' | 'warning' | 'danger' {
  if (status === 'valid' || status === 'submitted') return 'success';
  if (status === 'queued') return 'info';
  return status === 'invalid' ? 'danger' : 'warning';
}
