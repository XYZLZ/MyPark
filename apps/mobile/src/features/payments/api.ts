import { parseListEnvelope, receiptSchema, type Page, type Receipt } from '@mypark/contracts';

import { unwrap } from '@/services/httpClient';
import { http } from '@/services/runtime';

const PAYMENTS_LIMIT = 20;
const parseReceipts = parseListEnvelope(receiptSchema);

export async function listPayments(opts: { cursor?: string | null } = {}): Promise<{ items: Receipt[]; page: Page }> {
  const query: Record<string, string> = { limit: String(PAYMENTS_LIMIT) };
  if (opts.cursor) query.cursor = opts.cursor;
  return unwrap(await http.request({ method: 'GET', path: '/v1/payments', query, auth: true }), parseReceipts);
}
