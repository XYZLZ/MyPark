'use client';

import { RESERVATION_STATUSES, type AdminReservation, type ReservationStatus } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { LoadMore } from '@/components/admin/LoadMore';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import { listReservations, type ReservationFilters } from '../api';
import { adminKeys } from '../keys';

const FILTER_NAMES = ['status', 'from', 'to', 'plate', 'q'] as const;
const COLUMNS = ['code', 'plate', 'driver', 'arrival', 'status', 'fee'] as const;
const LINK =
  'rounded-control font-mono font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** A status the URL carries that the API does not know would only produce a 422: treat it as no filter. */
function filtersFromUrl(params: URLSearchParams): ReservationFilters {
  const { status, ...rest } = filtersFromSearchParams(params, FILTER_NAMES);
  const known = RESERVATION_STATUSES.find((value) => value === status);
  return known ? { status: known as ReservationStatus, ...rest } : rest;
}

/** Reservas (§6.1, §9.2): URL-synced filters, keyset "Cargar más" and the three list states. */
export function ReservationsList() {
  const t = useTranslations('admin.reservations');
  const tStatus = useTranslations('reservations.status');
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<ReservationFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const fields: ReadonlyArray<FilterField<keyof ReservationFilters & string>> = [
    {
      name: 'status',
      label: t('filters.status'),
      kind: 'select',
      options: RESERVATION_STATUSES.map((value) => ({ value, label: tStatus(value) })),
    },
    { name: 'from', label: t('filters.from'), kind: 'date' },
    { name: 'to', label: t('filters.to'), kind: 'date' },
    { name: 'plate', label: t('filters.plate'), kind: 'text' },
    { name: 'q', label: t('filters.q'), kind: 'text' },
  ];

  const query = useInfiniteQuery({
    queryKey: adminKeys.reservations(filters),
    queryFn: ({ pageParam, signal }) => listReservations({ ...filters, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AdminReservation>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];

  let body: ReactNode;
  if (query.status === 'pending') body = <Loading />;
  else if (query.status === 'error' && items.length === 0) body = <LoadError onRetry={() => void query.refetch()} />;
  else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  else {
    body = (
      <>
        {query.isFetchNextPageError ? <LoadError onRetry={() => void query.fetchNextPage()} /> : null}
        <ReservationsTable items={items} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <FilterBar<ReservationFilters> fields={fields} value={filters} onChange={setFilters} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function ReservationsTable({ items }: { items: AdminReservation[] }) {
  const t = useTranslations('admin.reservations');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  return (
    <div
      role="region"
      aria-label={t('table.caption')}
      tabIndex={0}
      className="overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]"
    >
      <table className="w-full min-w-190 border-collapse text-left text-sm">
        <caption className="sr-only">{t('table.caption')}</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} scope="col" className="whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy">
                {t(`table.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2.5 text-left font-normal">
                <Link href={`/admin/reservations/${r.id}`} className={LINK}>
                  {r.id.slice(0, 8)}
                </Link>
              </th>
              <td className="whitespace-nowrap p-2.5 font-bold tabular-nums">{r.plate_display}</td>
              <td className="break-all p-2.5">{r.driver?.email ?? <span className="text-ink-muted">{t('deletedDriver')}</span>}</td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">
                {formatDate(r.arrival_at, locale)}, {formatClock(r.arrival_at, locale)}
              </td>
              <td className="p-2.5">
                <AdminStatusPill kind="reservation" status={r.status} />
              </td>
              <td className="whitespace-nowrap p-2.5 font-bold tabular-nums">
                {formatMoney(r.fee_cents, locale, (amount) => tMoney('dop', { amount }))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loading() {
  const t = useTranslations('admin.reservations');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.reservations');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
