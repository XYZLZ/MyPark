'use client';

import type { AdminStay } from '@mypark/contracts';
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
import { formatClock, formatDate } from '@/lib/format/time';
import { listStays, type StayFilters } from '../api';
import { adminKeys } from '../keys';

const FILTER_NAMES = ['status', 'credential', 'from', 'to'] as const;
const STATUSES = ['entry_pending', 'active', 'paid', 'exited', 'voided'] as const satisfies readonly AdminStay['status'][];
const CREDENTIALS = ['ticket', 'reservation', 'employee_card'] as const satisfies readonly AdminStay['credential_kind'][];
const COLUMNS = ['code', 'credential', 'plate', 'entered', 'status'] as const;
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

/** Estadías (§6.1, §9.2): URL-synced filters, keyset "Cargar más" and the three list states. */
export function StaysList() {
  const t = useTranslations('admin.stays');
  const tStatus = useTranslations('admin.common.status.stay');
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
  const query = useInfiniteQuery({
    queryKey: adminKeys.stays(request),
    queryFn: ({ pageParam, signal }) => listStays({ ...request, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AdminStay>();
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
        <StaysTable items={items} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <FilterBar<UiFilters> fields={fields} value={filters} onChange={setFilters} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function StaysTable({ items }: { items: AdminStay[] }) {
  const t = useTranslations('admin.stays');
  const locale = useLocale() as Locale;
  return (
    <div
      role="region"
      aria-label={t('table.caption')}
      tabIndex={0}
      className="overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]"
    >
      <table className="w-full min-w-170 border-collapse text-left text-sm">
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
          {items.map((s) => (
            <tr key={s.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2.5 text-left font-normal">
                <Link href={`/admin/stays/${s.id}`} className={LINK}>
                  {s.id.slice(0, 8)}
                </Link>
              </th>
              <td className="whitespace-nowrap p-2.5">{t(`credential.${s.credential_kind}`)}</td>
              <td className="whitespace-nowrap p-2.5 font-bold tabular-nums">{s.plate_display ?? '—'}</td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">
                {s.entered_at ? `${formatDate(s.entered_at, locale)}, ${formatClock(s.entered_at, locale)}` : '—'}
              </td>
              <td className="p-2.5">
                <AdminStatusPill kind="stay" status={s.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loading() {
  const t = useTranslations('admin.stays');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.stays');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
