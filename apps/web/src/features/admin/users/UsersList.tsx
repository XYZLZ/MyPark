'use client';

import type { AdminUserSummary } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';
import { listUsers, type UserFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const FILTER_NAMES = ['q', 'status', 'role'] as const;
const STATUSES = ['pending_verification', 'active', 'suspended', 'deleted'] as const satisfies readonly AdminUserSummary['status'][];
const ROLES = ['driver', 'admin'] as const satisfies readonly AdminUserSummary['role'][];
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

/** Usuarios › Conductores (§6.2): URL-synced filters, paged table. */
export function UsersList() {
  const t = useTranslations('admin.users');
  const locale = useLocale() as Locale;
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
  const list = usePagedList({
    listId: 'users',
    baseKey: adminKeys.users(request),
    fetchPage: ({ cursor, limit, signal }) => listUsers({ ...request, cursor, limit, signal }),
  });

  const columns: Column<AdminUserSummary>[] = [
    {
      id: 'name',
      header: t('table.name'),
      rowHeader: true,
      priority: 1,
      cell: (u) =>
        u.status === 'deleted' ? (
          <span className="break-words">{`${u.first_name} ${u.last_name}`}</span>
        ) : (
          <Link href={`/admin/users/${u.id}`} className={`${LINK} break-words`}>
            {u.first_name} {u.last_name}
          </Link>
        ),
    },
    { id: 'email', header: t('table.email'), cell: (u) => <span className="break-all">{u.email ?? t('deletedAccount')}</span> },
    { id: 'status', header: t('table.status'), cell: (u) => <AdminStatusPill kind="user" status={u.status} /> },
    { id: 'created', header: t('table.created'), nowrap: true, cell: (u) => <span className="tabular-nums">{formatDate(u.created_at, locale)}</span> },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(u) => u.id}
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
