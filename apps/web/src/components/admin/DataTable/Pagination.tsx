'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { PagedList } from '@/features/admin/paging/usePagedList';

/** Previous, Next and the range. The range is announced only after the user pages, never on first render. */
export function Pagination<T>({ caption, list }: { caption: string; list: PagedList<T> }) {
  const t = useTranslations('admin.table');
  const [paged, setPaged] = useState(false);
  const range = t('range', { from: list.firstRow, to: list.lastRow });
  return (
    <nav aria-label={t('pagination', { caption })} className="flex flex-wrap items-center justify-between gap-3 pt-4">
      <p className="text-sm text-ink-muted">{range}</p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          disabled={!list.hasPrevious}
          onClick={() => {
            setPaged(true);
            list.previous();
          }}
        >
          {t('previous')}
        </Button>
        <Button
          variant="outline"
          disabled={!list.hasNext}
          loading={list.isFetching && list.hasNext}
          loadingLabel={t('next')}
          onClick={() => {
            setPaged(true);
            void list.next();
          }}
        >
          {t('next')}
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {paged ? range : ''}
      </p>
    </nav>
  );
}
