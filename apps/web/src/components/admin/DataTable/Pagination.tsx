'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import type { PagedList } from '@/features/admin/paging/usePagedList';

/**
 * Previous, Next and the range. The range is the polite live region: it mounts with the first rows
 * (silent) and changes only when the new page's rows arrive, so Next never announces the old range.
 */
export function Pagination<T>({ caption, list }: { caption: string; list: PagedList<T> }) {
  const t = useTranslations('admin.table');
  return (
    <nav aria-label={t('pagination', { caption })} className="flex flex-wrap items-center justify-between gap-3 pt-4">
      <p aria-live="polite" aria-atomic="true" className="text-sm text-ink-muted">
        {t('range', { from: list.firstRow, to: list.lastRow })}
      </p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={!list.hasPrevious} onClick={list.previous}>
          {t('previous')}
        </Button>
        <Button
          variant="outline"
          disabled={!list.hasNext}
          loading={list.isPaging}
          loadingLabel={t('next')}
          onClick={() => void list.next()}
        >
          {t('next')}
        </Button>
      </div>
    </nav>
  );
}
