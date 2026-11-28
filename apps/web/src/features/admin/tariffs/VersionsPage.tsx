'use client';

import { ApiError, type PolicyVersion, type TariffVersion } from '@mypark/contracts';
import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { usePagedList, type PageRequest, type Paged } from '../paging/usePagedList';
import { VersionHistory, type HistoryField } from './VersionHistory';

type Version = TariffVersion | PolicyVersion;

type Props<V extends Version> = {
  title: string;
  /** Storage key part of the rows-per-page choice, for example `tariffs`. */
  listId: string;
  queryKey: QueryKey;
  fetchPage: (req: PageRequest) => Promise<Paged<V>>;
  fields: ReadonlyArray<HistoryField<V>>;
  /** The form, prefilled from the version in force. */
  renderForm: (current: V) => ReactNode;
};

/** Configuración › Tarifas / Políticas: the form for the version in force, then the version history (§9.4). */
export function VersionsPage<V extends Version>({ title, listId, queryKey, fetchPage, fields, renderForm }: Props<V>) {
  const t = useTranslations('admin.versions.history');
  const tr: Translator = useTranslations();
  const list = usePagedList<V>({ listId, baseKey: queryKey, fetchPage });

  // The version in force comes from the first page, whichever page is on screen: paging must never refill the form from a superseded version.
  // Same key as the first page of the list, so it shares its cache and adds no request.
  const first = useQuery({
    queryKey: [...queryKey, { limit: list.pageSize, cursor: null }],
    queryFn: ({ signal }) => fetchPage({ cursor: null, limit: list.pageSize, signal }),
    // A new page size must not blank the form: keep the version in force while the new key loads.
    placeholderData: keepPreviousData,
  });
  const firstItems = first.data?.items;
  const current = firstItems?.find((version) => version.state === 'current') ?? firstItems?.[0];

  let body: ReactNode;
  if (first.status === 'pending') {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  } else if (first.status === 'error') {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{first.error instanceof ApiError ? translateError(tr, first.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void first.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {/* Keyed by the version in force: a version that takes effect now refills the form with its values. */}
        {current ? <div key={current.id}>{renderForm(current)}</div> : null}
        <VersionHistory list={list} fields={fields} />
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
