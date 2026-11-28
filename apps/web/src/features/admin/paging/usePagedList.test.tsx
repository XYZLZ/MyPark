import { renderHook, act, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clearStoredMemory } from '@/lib/storage/local';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { ProvidersWrapper } from '@/testing/render';
import { usePagedList, type PageRequest, type PagedListOptions } from './usePagedList';

type Row = { id: string };
const KEY = 'mypark.admin.pageSize.things';

/** A server of `total` rows, paged by an offset cursor. */
function pageServer(total: number, fail?: (offset: number, call: number) => boolean) {
  let calls = 0;
  return (url: string) => {
    calls += 1;
    const params = new URL(url, 'http://x').searchParams;
    const offset = Number(params.get('cursor') ?? 0);
    const limit = Number(params.get('limit'));
    if (fail?.(offset, calls)) return jsonResponse(422, {});
    const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({ id: `r${offset + i}` }));
    return jsonResponse(200, { items, page: { next_cursor: offset + limit < total ? String(offset + limit) : null } });
  };
}

async function fetchPage({ cursor, limit, signal }: PageRequest) {
  const query = new URLSearchParams({ ...(cursor === null ? {} : { cursor }), limit: String(limit) });
  const res = await fetch(`/things?${query.toString()}`, { signal });
  if (!res.ok) throw new Error('failed');
  return (await res.json()) as { items: Row[]; page: { next_cursor: string | null } };
}

function setup(initial: Partial<PagedListOptions<Row>> = {}) {
  return renderHook(
    (props: Partial<PagedListOptions<Row>>) => ({
      list: usePagedList<Row>({ listId: 'things', baseKey: ['things', {}], fetchPage, ...props }),
      client: useQueryClient(),
    }),
    { wrapper: ProvidersWrapper, initialProps: initial },
  );
}

const urls = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  window.localStorage.clear();
  clearStoredMemory();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('usePagedList', () => {
  test('first page requests limit=25 and no cursor; range is 1–25', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.status).toBe('success'));
    const { list } = result.current;
    expect(urls(fetchMock)).toEqual(['/things?limit=25']);
    expect([list.rows.length, list.firstRow, list.lastRow, list.pageIndex, list.pageSize]).toEqual([25, 1, 25, 0, 25]);
    expect([list.hasPrevious, list.hasNext, list.listId]).toEqual([false, true, 'things']);
  });

  test('next pushes the cursor and shows rows 26–50; previous goes back', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));

    await act(() => result.current.list.next());
    expect(urls(fetchMock)).toEqual(['/things?limit=25', '/things?cursor=25&limit=25']);
    expect([result.current.list.pageIndex, result.current.list.firstRow, result.current.list.lastRow]).toEqual([1, 26, 50]);
    expect(result.current.list.rows[0]).toEqual({ id: 'r25' });
    expect(result.current.list.hasPrevious).toBe(true);

    act(() => result.current.list.previous());
    expect([result.current.list.pageIndex, result.current.list.firstRow]).toEqual([0, 1]);
  });

  test('a short last page reads 26–28', async () => {
    stubFetch(pageServer(28));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    expect([result.current.list.firstRow, result.current.list.lastRow, result.current.list.hasNext]).toEqual([26, 28, false]);
  });

  test('previous reads the cached page while it is fresh, without a request', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    const count = fetchMock.mock.calls.length;

    act(() => result.current.list.previous());
    await waitFor(() => expect(result.current.list.pageIndex).toBe(0));
    expect(result.current.list.rows).toHaveLength(25);
    expect(fetchMock.mock.calls.length).toBe(count);
  });

  test('a failed next keeps the current page and offers retry', async () => {
    const fetchMock = stubFetch(pageServer(60, (offset, call) => offset === 25 && call === 2));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));

    await act(() => result.current.list.next());
    expect(result.current.list.nextError).toBe(true);
    expect([result.current.list.pageIndex, result.current.list.rows[0]]).toEqual([0, { id: 'r0' }]);

    await act(async () => result.current.list.retry());
    await waitFor(() => expect(result.current.list.pageIndex).toBe(1));
    expect(result.current.list.nextError).toBe(false);
    expect(urls(fetchMock).filter((u) => u.includes('cursor=25'))).toHaveLength(2);
  });

  test('resets to the first page when the filters change', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    expect(result.current.list.pageIndex).toBe(1);

    rerender({ baseKey: ['things', { q: 'a' }] });
    expect(result.current.list.pageIndex).toBe(0);
    await waitFor(() => expect(urls(fetchMock).length).toBe(3));
    expect(urls(fetchMock)[2]).toBe('/things?limit=25');
  });

  test('resets to the first page when the page size changes', async () => {
    const fetchMock = stubFetch(pageServer(120));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());

    act(() => result.current.list.setPageSize(50));
    expect([result.current.list.pageIndex, result.current.list.pageSize]).toEqual([0, 50]);
    await waitFor(() => expect(urls(fetchMock).at(-1)).toBe('/things?limit=50'));
    expect(window.localStorage.getItem(KEY)).toBe('50');
    await waitFor(() => expect(result.current.list.rows).toHaveLength(50));
  });

  test('an empty non-first page falls back to the first page', async () => {
    let emptied = false;
    const base = pageServer(60);
    stubFetch((url) => (emptied && url.includes('cursor=25') ? jsonResponse(200, { items: [], page: { next_cursor: null } }) : base(url)));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    expect(result.current.list.pageIndex).toBe(1);

    emptied = true;
    await act(() => result.current.client.invalidateQueries({ queryKey: ['things'] }));
    await waitFor(() => expect(result.current.list.pageIndex).toBe(0));
    expect(result.current.list.rows).toHaveLength(25);
  });

  test('the stored page size is used; junk falls back to 25', async () => {
    stubFetch(pageServer(200));
    for (const [stored, size] of [['50', 50], ['999', 25], ['x', 25], ['{oops', 25]] as const) {
      window.localStorage.setItem(KEY, stored);
      const { result, unmount } = setup();
      expect(result.current.list.pageSize).toBe(size);
      unmount();
    }
  });

  test('local storage that throws or holds junk falls back', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const fetchMock = stubFetch(pageServer(120));
    const { result } = setup();
    expect(result.current.list.pageSize).toBe(25);
    act(() => result.current.list.setPageSize(50));
    expect(result.current.list.pageSize).toBe(50);
    await waitFor(() => expect(urls(fetchMock).at(-1)).toBe('/things?limit=50'));
  });

  test('the server snapshot is the default size', () => {
    window.localStorage.setItem(KEY, '100');
    stubFetch(pageServer(10));
    function Probe() {
      return createElement('span', null, String(usePagedList<Row>({ listId: 'things', baseKey: ['things'], fetchPage }).pageSize));
    }
    expect(renderToString(createElement(ProvidersWrapper, null, createElement(Probe)))).toContain('25');
  });

  test('an error on the first page has status error and retry refetches', async () => {
    const fetchMock = stubFetch(pageServer(10, (_o, call) => call === 1));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.status).toBe('error'));

    act(() => result.current.list.retry());
    await waitFor(() => expect(result.current.list.status).toBe('success'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('the page key keeps the base prefix', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result } = setup({ baseKey: ['things', { q: 'a' }] });
    await waitFor(() => expect(result.current.list.status).toBe('success'));
    expect(result.current.client.getQueryCache().getAll()[0]!.queryKey).toEqual(['things', { q: 'a' }, { limit: 25, cursor: null }]);

    await act(() => result.current.client.invalidateQueries({ queryKey: ['things'] }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('usePagedList, scope changes and double clicks', () => {
  test('going back to an earlier filter starts on the first page', async () => {
    const fetchMock = stubFetch(pageServer(60));
    const { result, rerender } = setup({ baseKey: ['things', { q: 'a' }] });
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    expect(result.current.list.pageIndex).toBe(1);

    rerender({ baseKey: ['things', { q: 'b' }] });
    await waitFor(() => expect(result.current.list.status).toBe('success'));
    rerender({ baseKey: ['things', { q: 'a' }] });

    expect(result.current.list.pageIndex).toBe(0);
    await waitFor(() => expect(result.current.list.rows[0]).toEqual({ id: 'r0' }));
    expect(urls(fetchMock).filter((u) => u.includes('cursor=25'))).toHaveLength(1);
  });

  test('a failed next does not come back after a filter round trip', async () => {
    stubFetch(pageServer(60, (offset) => offset === 25));
    const { result, rerender } = setup({ baseKey: ['things', { q: 'a' }] });
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));
    await act(() => result.current.list.next());
    expect(result.current.list.nextError).toBe(true);

    rerender({ baseKey: ['things', { q: 'b' }] });
    await waitFor(() => expect(result.current.list.status).toBe('success'));
    rerender({ baseKey: ['things', { q: 'a' }] });
    expect(result.current.list.nextError).toBe(false);
  });

  test('a double click on next sends one request and moves one page', async () => {
    const fetchMock = stubFetch(pageServer(100));
    const { result } = setup();
    await waitFor(() => expect(result.current.list.hasNext).toBe(true));

    await act(async () => {
      await Promise.all([result.current.list.next(), result.current.list.next()]);
    });

    expect(result.current.list.pageIndex).toBe(1);
    expect(urls(fetchMock).filter((u) => u.includes('cursor=25'))).toHaveLength(1);
  });
});
