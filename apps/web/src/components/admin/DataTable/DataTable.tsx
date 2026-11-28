'use client';

import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { PAGE_SIZES, type PageSize } from '@/features/admin/paging/usePagedList';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { CardView } from './CardView';
import { Pagination } from './Pagination';
import { TableView } from './TableView';
import type { DataTableProps } from './types';

const SELECT_CLASS =
  'block h-12 w-auto rounded-control border border-control-line bg-surface px-3 text-ink outline-none hover:border-ink-muted ' +
  'focus:border-2 focus:border-brand-navy focus:px-[11px] focus:shadow-[0_0_0_3px_var(--color-brand-sky-strong)]';

/**
 * The shared admin list: a toolbar slot and the rows-per-page select, then a table (md and up) or
 * cards, the states, and the paging bar. The page keeps its filters, links, dialogs and copy.
 */
export function DataTable<T>({
  caption,
  columns,
  rowKey,
  list,
  empty,
  errorText,
  loadingLabel,
  toolbar,
  actions,
  actionsName,
  rowDetail,
  minWidth = 'min-w-170',
}: DataTableProps<T>) {
  const t = useTranslations('admin.table');
  const wide = useMediaQuery('(min-width: 48rem)');
  const hasRows = list.rows.length > 0;
  // Rows from the previous key stay on screen while the new page loads: they are marked busy so a stale page is never presented as current.
  // A background refetch of the current page leaves current rows, so it is not busy.
  // A placeholder with no rows (the previous key was empty) is still a query that has not answered: show loading, never the empty copy.
  const busy = list.isPlaceholder && hasRows;
  const sizeId = useId();
  const common = { caption, columns, rowKey, actions, actionsName, rowDetail, rows: list.rows, listId: list.listId, busy };

  let body;
  if ((list.status === 'pending' || list.isPlaceholder) && !hasRows) {
    body = (
      <div role="status" aria-label={loadingLabel ?? t('loading')} className="grid gap-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} />
        ))}
      </div>
    );
  } else if (list.status === 'error' && !hasRows) {
    body = (
      <div>
        <Banner tone="error">
          <p>{errorText ?? t('error')}</p>
          <Button variant="outline" className="mt-3" onClick={list.retry}>
            {t('retry')}
          </Button>
        </Banner>
      </div>
    );
  } else if (!hasRows) {
    body = <div role="status">{empty}</div>;
  } else {
    body = (
      <>
        {list.nextError ? (
          <Banner tone="error">
            <p>{t('nextError')}</p>
            <Button variant="outline" className="mt-3" onClick={list.retry}>
              {t('retry')}
            </Button>
          </Banner>
        ) : null}
        {wide ? <TableView {...common} minWidth={minWidth} /> : <CardView {...common} />}
        <Pagination caption={caption} list={list} />
      </>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">{toolbar}</div>
        <div className="flex items-center gap-2">
          <label htmlFor={sizeId} className="text-sm font-semibold text-ink">
            {t('rowsPerPage')}
          </label>
          <select
            id={sizeId}
            className={SELECT_CLASS}
            value={list.pageSize}
            onChange={(event) => {
              const size = PAGE_SIZES.find((s) => s === Number(event.target.value));
              if (size !== undefined) list.setPageSize(size satisfies PageSize);
            }}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </div>
      {body}
    </div>
  );
}
