'use client';

import type { AdminUserSummary } from '@mypark/contracts';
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
import { formatDate } from '@/lib/format/time';
import { listUsers, type UserFilters } from '../api';
import { adminKeys } from '../keys';

const FILTER_NAMES = ['q', 'status', 'role'] as const;
const STATUSES = ['pending_verification', 'active', 'suspended', 'deleted'] as const satisfies readonly AdminUserSummary['status'][];
const ROLES = ['driver', 'admin'] as const satisfies readonly AdminUserSummary['role'][];
const COLUMNS = ['name', 'email', 'status', 'created'] as const;
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** What the URL carries, with values the API would answer 422 for left out. */
function filtersFromUrl(params: URLSearchParams): Record<(typeof FILTER_NAMES)[number], string | undefined> {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    q: found.q,
    status: STATUSES.find((value) => value === found.status),
    role: ROLES.find((value) => value === found.role),
  };
}

type UiFilters = ReturnType<typeof filtersFromUrl>;

/** Usuarios › Conductores (§6.2): URL-synced filters, keyset "Cargar más" and the three list states. */
export function UsersList() {
  const t = useTranslations('admin.users');
  const tStatus = useTranslations('admin.common.status.user');
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<UiFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const fields: ReadonlyArray<FilterField<keyof UiFilters>> = [
    { name: 'q', label: t('filters.q'), kind: 'text' },
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
    { name: 'role', label: t('filters.role'), kind: 'select', options: ROLES.map((value) => ({ value, label: t(`role.${value}`) })) },
  ];

  const request: UserFilters = { q: filters.q, status: filters.status as UserFilters['status'], role: filters.role as UserFilters['role'] };
  const query = useInfiniteQuery({
    queryKey: adminKeys.users(request),
    queryFn: ({ pageParam, signal }) => listUsers({ ...request, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AdminUserSummary>();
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
        <UsersTable items={items} />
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

function UsersTable({ items }: { items: AdminUserSummary[] }) {
  const t = useTranslations('admin.users');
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
          {items.map((u) => (
            <tr key={u.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2.5 text-left font-normal">
                {u.status === 'deleted' ? (
                  `${u.first_name} ${u.last_name}`
                ) : (
                  <Link href={`/admin/users/${u.id}`} className={LINK}>
                    {u.first_name} {u.last_name}
                  </Link>
                )}
              </th>
              <td className="p-2.5 break-all">{u.email ?? t('deletedAccount')}</td>
              <td className="p-2.5">
                <AdminStatusPill kind="user" status={u.status} />
              </td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">{formatDate(u.created_at, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loading() {
  const t = useTranslations('admin.users');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.users');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
