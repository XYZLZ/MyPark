'use client';

import { useLocale, useTranslations } from 'next-intl';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { PageHeader } from '@/components/ui/PageHeader';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';
import { listAdmins, type AdminUser } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { InviteAdminForm } from './InviteAdminForm';

/** Usuarios › Administradores (C17): the invitation form over the paged list of admins with their invite state. */
export function AdminsPage() {
  const t = useTranslations('admin.admins');
  const locale = useLocale() as Locale;
  const list = usePagedList({
    listId: 'admins',
    baseKey: adminKeys.admins,
    fetchPage: ({ cursor, limit, signal }) => listAdmins(cursor, limit, signal),
  });

  const columns: Column<AdminUser>[] = [
    {
      id: 'name',
      header: t('table.name'),
      rowHeader: true,
      priority: 1,
      cell: (a) => (
        <span className="break-words">
          {a.first_name} {a.last_name}
        </span>
      ),
    },
    { id: 'email', header: t('table.email'), cell: (a) => <span className="break-all">{a.email}</span> },
    { id: 'status', header: t('table.status'), cell: (a) => <AdminStatusPill kind="invite" status={a.status} /> },
    { id: 'created', header: t('table.created'), nowrap: true, cell: (a) => <span className="tabular-nums">{formatDate(a.created_at, locale)}</span> },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <InviteAdminForm />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(a) => a.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
        />
      </section>
    </div>
  );
}
