'use client';

import type { ArrivalException } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listArrivalExceptions, type ArrivalExceptionFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const FILTER_NAMES = ['from', 'to'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WRAP = 'break-words [overflow-wrap:anywhere]';
const LINK =
  'rounded-control font-mono font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** What the URL carries: values the API would answer 422 for are left out. */
function filtersFromUrl(params: URLSearchParams): ArrivalExceptionFilters {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  const next: ArrivalExceptionFilters = {};
  if (found.from && DATE.test(found.from)) next.from = found.from;
  if (found.to && DATE.test(found.to)) next.to = found.to;
  if (next.from && next.to && next.from > next.to) delete next.to;
  return next;
}

/** Excepciones de llegada (§7.5): the late arrivals an admin excused, newest first, with a date range. */
export function ArrivalExceptionsList() {
  const t = useTranslations('admin.arrivalExceptions');
  const tStatus = useTranslations('reservations.status');
  const locale = useLocale() as Locale;
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<ArrivalExceptionFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  const [error, setError] = useState(false);
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const fields: ReadonlyArray<FilterField<'from' | 'to'>> = [
    { name: 'from', label: t('filters.from'), kind: 'date' },
    { name: 'to', label: t('filters.to'), kind: 'date' },
  ];

  const list = usePagedList({
    listId: 'arrival-exceptions',
    baseKey: adminKeys.arrivalExceptions(filters),
    fetchPage: ({ cursor, limit, signal }) => listArrivalExceptions({ ...filters, cursor, limit, signal }),
  });

  const columns: Column<ArrivalException>[] = [
    {
      id: 'date',
      header: t('table.date'),
      rowHeader: true,
      priority: 1,
      nowrap: true,
      cell: (row) => (
        <span className="tabular-nums">
          {formatDate(row.created_at, locale)}, {formatClock(row.created_at, locale)}
        </span>
      ),
    },
    {
      id: 'reservation',
      header: t('table.reservation'),
      cell: (row) => (
        <Link href={`/admin/reservations/${row.reservation_id}`} className={LINK}>
          {row.reservation_id.slice(0, 8)}
        </Link>
      ),
    },
    { id: 'driver', header: t('table.driver'), cell: (row) => <span className={WRAP}>{row.driver_name || t('deletedDriver')}</span> },
    { id: 'plate', header: t('table.plate'), nowrap: true, cell: (row) => <span className="font-bold tabular-nums">{row.plate_display}</span> },
    { id: 'reason', header: t('table.reason'), cell: (row) => <span className={WRAP}>{row.reason}</span> },
    { id: 'admin', header: t('table.admin'), cell: (row) => <span className={WRAP}>{row.created_by.name}</span> },
    { id: 'status', header: t('table.status'), nowrap: true, cell: (row) => tStatus(row.reservation_status) },
  ];

  return (
    <div>
      <PageHeader title={t('listTitle')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('listTitle')}
          columns={columns}
          rowKey={(row) => row.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={
            <>
              <FilterBar<ArrivalExceptionFilters>
                fields={fields}
                value={filters}
                onChange={setFilters}
                reject={(name, raw) => {
                  const broken =
                    raw !== '' && ((name === 'from' && filters.to !== undefined && raw > filters.to) || (name === 'to' && filters.from !== undefined && raw < filters.from));
                  setError(broken);
                  return broken;
                }}
              />
              {error ? (
                <p role="alert" className="-mt-2 mb-4 text-sm font-medium text-danger">
                  {t('rangeError')}
                </p>
              ) : null}
            </>
          }
        />
      </section>
    </div>
  );
}
