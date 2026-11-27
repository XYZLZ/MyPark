'use client';

import { RESERVATION_STATUSES, type AdminReservation, type ReservationStatus } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import { listReservations, type ReservationFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const FILTER_NAMES = ['status', 'from', 'to', 'plate', 'q'] as const;
const LINK =
  'rounded-control font-mono font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** A status the URL carries that the API does not know would only produce a 422: treat it as no filter. */
function filtersFromUrl(params: URLSearchParams): ReservationFilters {
  const { status, ...rest } = filtersFromSearchParams(params, FILTER_NAMES);
  const known = RESERVATION_STATUSES.find((value) => value === status);
  return known ? { status: known as ReservationStatus, ...rest } : rest;
}

/** Reservas (§6.1, §9.2): URL-synced filters and the shared paged table. */
export function ReservationsList() {
  const t = useTranslations('admin.reservations');
  const tStatus = useTranslations('reservations.status');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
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

  const list = usePagedList({
    listId: 'reservations',
    baseKey: adminKeys.reservations(filters),
    fetchPage: ({ cursor, limit, signal }) => listReservations({ ...filters, cursor, limit, signal }),
  });

  const columns: Column<AdminReservation>[] = [
    {
      id: 'code',
      header: t('table.code'),
      rowHeader: true,
      priority: 1,
      cell: (r) => (
        <Link href={`/admin/reservations/${r.id}`} className={LINK}>
          {r.id.slice(0, 8)}
        </Link>
      ),
    },
    { id: 'plate', header: t('table.plate'), nowrap: true, cell: (r) => <span className="font-bold tabular-nums">{r.plate_display}</span> },
    {
      id: 'driver',
      header: t('table.driver'),
      cell: (r) => <span className="break-all">{r.driver?.email ?? <span className="text-ink-muted">{t('deletedDriver')}</span>}</span>,
    },
    {
      id: 'arrival',
      header: t('table.arrival'),
      nowrap: true,
      cell: (r) => (
        <span className="tabular-nums">
          {formatDate(r.arrival_at, locale)}, {formatClock(r.arrival_at, locale)}
        </span>
      ),
    },
    { id: 'status', header: t('table.status'), cell: (r) => <AdminStatusPill kind="reservation" status={r.status} /> },
    {
      id: 'fee',
      header: t('table.fee'),
      nowrap: true,
      cell: (r) => <span className="font-bold tabular-nums">{formatMoney(r.fee_cents, locale, (amount) => tMoney('dop', { amount }))}</span>,
    },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(r) => r.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={<FilterBar<ReservationFilters> fields={fields} value={filters} onChange={setFilters} />}
          minWidth="min-w-190"
        />
      </section>
    </div>
  );
}
