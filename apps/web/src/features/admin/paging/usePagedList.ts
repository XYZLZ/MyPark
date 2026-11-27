import { hashKey, keepPreviousData, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStoredValue } from '@/lib/storage/local';

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 25;
export type Paged<T> = { items: T[]; page: { next_cursor: string | null } };
export type PageRequest = { cursor: string | null; limit: PageSize; signal: AbortSignal };
export type PagedListOptions<T> = {
  /** Storage key part, for example `users`. */
  listId: string;
  /** For example `adminKeys.users(request)`. The hook appends `{ limit, cursor }`. */
  baseKey: QueryKey;
  fetchPage: (req: PageRequest) => Promise<Paged<T>>;
};
export type PagedList<T> = {
  listId: string;
  rows: T[];
  status: 'pending' | 'error' | 'success';
  /** 0-based. */
  pageIndex: number;
  pageSize: PageSize;
  setPageSize: (size: PageSize) => void;
  /** 1-based; both 0 when `rows` is empty. */
  firstRow: number;
  lastRow: number;
  hasPrevious: boolean;
  hasNext: boolean;
  previous: () => void;
  next: () => Promise<void>;
  /** Any fetch of the shown page or of the next one. */
  isFetching: boolean;
  /** The rows shown belong to the previous key (a new page or filter is loading). */
  isPlaceholder: boolean;
  /** A Next fetch is in flight. */
  isPaging: boolean;
  nextError: boolean;
  /** Refetches the shown page, or retries Next when it failed. */
  retry: () => void;
};

const STORAGE_PREFIX = 'mypark.admin.pageSize.';
const NO_ROWS: never[] = [];
const NO_CURSORS: string[] = [];

function parsePageSize(raw: unknown): PageSize | null {
  return PAGE_SIZES.find((size) => size === raw) ?? null;
}

/**
 * Keyset paging, one page at a time. The page is keyed by its cursor, so every
 * invalidation by the base key prefix reaches the shown page. Previous reads the
 * cached page from a client-side cursor stack.
 */
export function usePagedList<T>({ listId, baseKey, fetchPage }: PagedListOptions<T>): PagedList<T> {
  const queryClient = useQueryClient();
  const [pageSize, storePageSize] = useStoredValue(`${STORAGE_PREFIX}${listId}`, parsePageSize, DEFAULT_PAGE_SIZE);

  // A new filter set or page size starts again at the first page.
  const scope = `${hashKey(baseKey)}|${pageSize}`;
  const [paging, setPaging] = useState<{ scope: string; cursors: string[] }>({ scope, cursors: NO_CURSORS });
  if (paging.scope !== scope) setPaging({ scope, cursors: NO_CURSORS });
  const cursors = paging.scope === scope ? paging.cursors : NO_CURSORS;
  const pageIndex = cursors.length;
  const cursor = cursors.at(-1) ?? null;

  const fetchRef = useRef(fetchPage);
  useEffect(() => {
    fetchRef.current = fetchPage;
  });

  const query = useQuery({
    queryKey: [...baseKey, { limit: pageSize, cursor }],
    queryFn: ({ signal }) => fetchRef.current({ cursor, limit: pageSize, signal }),
    placeholderData: keepPreviousData,
  });

  const rows = query.data?.items ?? (NO_ROWS as T[]);
  const nextCursor = query.isPlaceholderData ? null : (query.data?.page.next_cursor ?? null);

  // A page past the first that comes back empty (after a mutation or a live refetch) is gone.
  const emptyPastFirst = pageIndex > 0 && query.isSuccess && !query.isPlaceholderData && rows.length === 0;
  if (emptyPastFirst) setPaging({ scope, cursors: NO_CURSORS });

  const [nextFetching, setNextFetching] = useState(false);
  const [nextFailure, setNextFailure] = useState<{ scope: string; depth: number } | null>(null);
  if (nextFailure !== null && nextFailure.scope !== scope) setNextFailure(null);
  const nextError = nextFailure?.scope === scope && nextFailure.depth === pageIndex;
  const busy = useRef(false);

  const next = useCallback(async () => {
    if (nextCursor === null || busy.current) return;
    busy.current = true;
    setNextFailure(null);
    setNextFetching(true);
    try {
      await queryClient.fetchQuery({
        queryKey: [...baseKey, { limit: pageSize, cursor: nextCursor }],
        queryFn: ({ signal }) => fetchRef.current({ cursor: nextCursor, limit: pageSize, signal }),
      });
      setPaging((prev) => {
        const current = prev.scope === scope ? prev.cursors : NO_CURSORS;
        return current.length === pageIndex ? { scope, cursors: [...current, nextCursor] } : prev;
      });
    } catch {
      setNextFailure({ scope, depth: pageIndex });
    } finally {
      busy.current = false;
      setNextFetching(false);
    }
  }, [baseKey, nextCursor, pageIndex, pageSize, queryClient, scope]);

  const previous = useCallback(() => {
    setPaging((prev) => {
      const current = prev.scope === scope ? prev.cursors : NO_CURSORS;
      return current.length === 0 ? prev : { scope, cursors: current.slice(0, -1) };
    });
  }, [scope]);

  const setPageSize = useCallback(
    (size: PageSize) => {
      if (size !== pageSize) storePageSize(size);
    },
    [pageSize, storePageSize],
  );

  const refetch = query.refetch;
  const retry = useCallback(() => {
    if (nextError) void next();
    else void refetch();
  }, [nextError, next, refetch]);

  const firstRow = rows.length === 0 ? 0 : pageIndex * pageSize + 1;
  return {
    listId,
    rows,
    status: query.status,
    pageIndex,
    pageSize,
    setPageSize,
    firstRow,
    lastRow: rows.length === 0 ? 0 : firstRow + rows.length - 1,
    hasPrevious: pageIndex > 0,
    hasNext: nextCursor !== null,
    previous,
    next,
    isFetching: query.isFetching || nextFetching,
    isPlaceholder: query.isPlaceholderData,
    isPaging: nextFetching,
    nextError,
    retry,
  };
}
