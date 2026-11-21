import { parseListEnvelope, receiptSchema, type Page, type Receipt } from '@mypark/contracts';
import { apiFetch } from '@/lib/api/client';

const PAYMENTS_LIMIT = 20;
const parseReceipts = parseListEnvelope(receiptSchema);

export function listPayments(opts: { cursor?: string | null; signal?: AbortSignal } = {}): Promise<{ items: Receipt[]; page: Page }> {
  const params = new URLSearchParams({ limit: String(PAYMENTS_LIMIT) });
  if (opts.cursor) params.set('cursor', opts.cursor);
  return apiFetch(`/api/v1/payments?${params}`, parseReceipts, { signal: opts.signal });
}
