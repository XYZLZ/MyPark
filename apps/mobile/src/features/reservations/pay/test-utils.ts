import { ApiError } from '@mypark/contracts';
import { reservationPendingFixture } from '@mypark/contracts/fixtures';
import { act } from '@testing-library/react-native';

import type { HttpRequest, RequestResult } from '@/services/httpClient';
import { http } from '@/services/runtime';

// Test files mock '@/services/runtime' with `{ http: { request: jest.fn() } }`.

export const NOW = Date.parse('2026-11-30T13:02:00Z'); // 8 minutes before payment_due_at
export const DUE = Date.parse(reservationPendingFixture.payment_due_at);

/** What `http.request` rejects with when nothing came back. */
export const offline = () => Promise.reject(new ApiError({ code: 'client.network', message: 'client.network' }));
export const timedOut = () => Promise.reject(new ApiError({ code: 'client.timeout', message: 'client.timeout' }));

type Reply = RequestResult | (() => RequestResult | Promise<RequestResult>);

/** POSTs take the `pay` replies in order and GETs the `get` replies; the last one repeats. */
export function payApi({ pay = [], get = [] }: { pay?: Reply[]; get?: Reply[] }) {
  const request = jest.mocked(http.request);
  const queues = { POST: [...pay], GET: [...get] } as Record<HttpRequest['method'], Reply[]>;
  request.mockReset();
  request.mockImplementation(async (req) => {
    const queue = queues[req.method];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (!next) throw new Error(`unexpected ${req.method} ${req.path}`);
    return typeof next === 'function' ? next() : next;
  });
  const calls = (method: string) => request.mock.calls.filter(([req]) => req.method === method).map(([req]) => req);
  return {
    posts: () => calls('POST'),
    gets: () => calls('GET'),
    keyOf: (n: number) => calls('POST')[n]!.headers?.['Idempotency-Key'],
  };
}

export const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
