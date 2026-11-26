'use client';

import { ApiError, type PolicyVersion, type TariffVersion } from '@mypark/contracts';
import { useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { VersionHistory, type HistoryField } from './VersionHistory';

type Version = TariffVersion | PolicyVersion;

type Props<V extends Version> = {
  title: string;
  queryKey: QueryKey;
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<{ items: V[]; page: { next_cursor: string | null } }>;
  fields: ReadonlyArray<HistoryField<V>>;
  /** The form, prefilled from the version in force. */
  renderForm: (current: V) => ReactNode;
};

/** Configuración › Tarifas / Políticas: the form for the version in force, then the version history (§9.4). */
export function VersionsPage<V extends Version>({ title, queryKey, fetchPage, fields, renderForm }: Props<V>) {
  const t = useTranslations('admin.versions.history');
  const tr: Translator = useTranslations();
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchPage(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<number, V>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];
  const current = items.find((version) => version.state === 'current') ?? items[0];

  let body: ReactNode;
  if (query.status === 'pending') {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  } else if (query.status === 'error') {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {/* Keyed by the version in force: a version that takes effect now refills the form with its values. */}
        {current ? <div key={current.id}>{renderForm(current)}</div> : null}
        <VersionHistory
          items={items}
          fields={fields}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={() => void query.fetchNextPage()}
        />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={title} />
      {body}
    </div>
  );
}
