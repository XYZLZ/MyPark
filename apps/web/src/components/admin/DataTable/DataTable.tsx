'use client';

import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Skeleton';
import { PAGE_SIZES, type PageSize } from '@/features/admin/paging/usePagedList';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { CardView } from './CardView';
import { Pagination } from './Pagination';
import { TableView } from './TableView';
import type { DataTableProps } from './types';

const SELECT_CLASS = inputClass.replace('w-full', 'w-auto');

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
  // A refetch keeps the previous rows on screen: they are marked busy so a stale page is never presented as current.
  const busy = list.isFetching && hasRows;
  const sizeId = `${list.listId}-page-size`;
  const common = { caption, columns, rowKey, actions, actionsName, rowDetail, rows: list.rows, listId: list.listId, busy };

  let body;
  if (list.status === 'pending' && !hasRows) {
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
        <div className="min-w-0 flex-1">{toolbar}</div>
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
