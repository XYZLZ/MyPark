'use client';

import type { PolicyVersion, TariffVersion } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import type { Locale } from '@/i18n/routing';
import type { PagedList } from '../paging/usePagedList';
import { formatWhen } from './versionForm';

type Version = TariffVersion | PolicyVersion;

export type HistoryField<V extends Version> = { label: string; read: (version: V) => number; format: (value: number) => string };

type Props<V extends Version> = {
  /** Newest saved first, as the server sends them. */
  list: PagedList<V>;
  fields: ReadonlyArray<HistoryField<V>>;
};

/**
 * The versions of a tariff or policy, each with its state and what changed against the one saved before it (§9.4).
 * The last row of a page compares with the first row of the next one, so it says so instead of showing an empty cell.
 */
export function VersionHistory<V extends Version>({ list, fields }: Props<V>) {
  const t = useTranslations('admin.versions.history');
  const locale = useLocale() as Locale;

  const columns: Column<V>[] = [
    { id: 'state', header: t('state'), nowrap: true, cell: (version) => <AdminStatusPill kind="version" status={version.state} /> },
    { id: 'effectiveFrom', header: t('effectiveFrom'), rowHeader: true, priority: 1, nowrap: true, cell: (version) => formatWhen(version.effective_from, locale) },
    {
      id: 'createdBy',
      header: t('createdBy'),
      cell: (version) => (version.created_by ? `${version.created_by.first_name} ${version.created_by.last_name}` : t('system')),
    },
    {
      id: 'changes',
      header: t('changes'),
      cell: (version) => {
        const previous = list.rows[list.rows.indexOf(version) + 1];
        // While placeholder rows show, whether a next page exists is not known yet: say nothing rather than the wrong thing.
        if (!previous) return list.isPlaceholder ? null : <span className="text-ink-muted">{list.hasNext ? t('comparesNext') : t('initial')}</span>;
        const changed = fields.filter((field) => field.read(version) !== field.read(previous));
        if (changed.length === 0) return <span className="text-ink-muted">{t('noChanges')}</span>;
        return (
          <ul aria-label={t('changes')} className="flex flex-col gap-0.5 text-ink">
            {changed.map((field) => (
              <li key={field.label}>
                <span className="font-medium">{field.label}:</span> {field.format(field.read(previous))} → {field.format(field.read(version))}
              </li>
            ))}
          </ul>
        );
      },
    },
  ];

  return (
    <section aria-labelledby="version-history-heading" className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 id="version-history-heading" className="mb-3 text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      <DataTable
        caption={t('title')}
        columns={columns}
        rowKey={(version) => String(version.id)}
        list={list}
        loadingLabel={t('loading')}
        errorText={t('error')}
        empty={<p className="text-ink-muted">{t('empty')}</p>}
      />
    </section>
  );
}
