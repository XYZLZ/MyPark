import { reservationPendingFixture } from '@mypark/contracts/fixtures';
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { stubFetch } from '@/testing/fetch';

export const NOW = Date.parse('2026-11-30T13:02:00Z'); // 8 minutes before payment_due_at
export const DUE = Date.parse(reservationPendingFixture.payment_due_at);
export const offline = () => Promise.reject(new TypeError('offline'));

type Reply = Response | (() => Response | Promise<Response>);

/** POSTs take the `pay` replies in order and GETs the `get` replies; the last one repeats. */
export function payApi({ pay = [], get = [] }: { pay?: Reply[]; get?: Reply[] }) {
  const queues = { POST: [...pay], GET: [...get] };
  const mock = stubFetch(async (url, init) => {
    const queue = queues[(init.method ?? 'GET') as 'POST' | 'GET'];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (!next) throw new Error(`unexpected ${init.method} ${url}`);
    return typeof next === 'function' ? next() : next.clone();
  });
  const calls = (method: string) => mock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);
  return {
    posts: () => calls('POST'),
    gets: () => calls('GET'),
    keyOf: (n: number) => new Headers(calls('POST')[n]![1]!.headers).get('Idempotency-Key'),
  };
}

export const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
