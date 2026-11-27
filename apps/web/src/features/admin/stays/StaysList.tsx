'use client';

import type { AdminStay } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listStays, type StayFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const FILTER_NAMES = ['status', 'credential', 'from', 'to'] as const;
const STATUSES = ['entry_pending', 'active', 'paid', 'exited', 'voided'] as const satisfies readonly AdminStay['status'][];
const CREDENTIALS = ['ticket', 'reservation', 'employee_card'] as const satisfies readonly AdminStay['credential_kind'][];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The lot's offset: America/Santo_Domingo has no daylight saving time. */
const LOT_OFFSET = '-04:00';
const LINK =
  'rounded-control font-mono font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** What the URL carries, with values the API would answer 422 for left out. `from`/`to` stay `YYYY-MM-DD` for the date inputs. */
function filtersFromUrl(params: URLSearchParams): Record<(typeof FILTER_NAMES)[number], string | undefined> {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    status: STATUSES.find((value) => value === found.status),
    credential: CREDENTIALS.find((value) => value === found.credential),
    from: found.from && DAY.test(found.from) ? found.from : undefined,
    to: found.to && DAY.test(found.to) ? found.to : undefined,
  };
}

type UiFilters = ReturnType<typeof filtersFromUrl>;

/** The API bounds `accepted_at` with instants (RFC 3339): the whole local day, in the lot's time zone. */
function toRequest(filters: UiFilters): StayFilters {
  return {
    status: filters.status as StayFilters['status'],
    credential: filters.credential as StayFilters['credential'],
    from: filters.from ? `${filters.from}T00:00:00${LOT_OFFSET}` : undefined,
    to: filters.to ? `${filters.to}T23:59:59.999${LOT_OFFSET}` : undefined,
  };
}

/** Estadías (§6.1, §9.2): URL-synced filters and the shared paged table. */
export function StaysList() {
  const t = useTranslations('admin.stays');
  const tStatus = useTranslations('admin.common.status.stay');
  const locale = useLocale() as Locale;
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<UiFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const fields: ReadonlyArray<FilterField<keyof UiFilters>> = [
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
    {
      name: 'credential',
      label: t('filters.credential'),
      kind: 'select',
      options: CREDENTIALS.map((value) => ({ value, label: t(`credential.${value}`) })),
    },
    { name: 'from', label: t('filters.from'), kind: 'date' },
    { name: 'to', label: t('filters.to'), kind: 'date' },
  ];

  const request = toRequest(filters);
  const list = usePagedList({
    listId: 'stays',
    baseKey: adminKeys.stays(request),
    fetchPage: ({ cursor, limit, signal }) => listStays({ ...request, cursor, limit, signal }),
  });

  const columns: Column<AdminStay>[] = [
    {
      id: 'code',
      header: t('table.code'),
      rowHeader: true,
      priority: 1,
      cell: (s) => (
        <Link href={`/admin/stays/${s.id}`} className={LINK}>
          {s.id.slice(0, 8)}
        </Link>
      ),
    },
    { id: 'credential', header: t('table.credential'), nowrap: true, cell: (s) => t(`credential.${s.credential_kind}`) },
    { id: 'plate', header: t('table.plate'), nowrap: true, cell: (s) => <span className="font-bold tabular-nums">{s.plate_display ?? '—'}</span> },
    {
      id: 'entered',
      header: t('table.entered'),
      nowrap: true,
      cell: (s) => (
        <span className="tabular-nums">{s.entered_at ? `${formatDate(s.entered_at, locale)}, ${formatClock(s.entered_at, locale)}` : '—'}</span>
      ),
    },
    { id: 'status', header: t('table.status'), cell: (s) => <AdminStatusPill kind="stay" status={s.status} /> },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(s) => s.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={<FilterBar<UiFilters> fields={fields} value={filters} onChange={setFilters} />}
        />
      </section>
    </div>
  );
}
