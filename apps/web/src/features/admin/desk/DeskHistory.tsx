'use client';

import type { DeskEntry } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { SelectFilter } from '@/components/admin/SelectFilter';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listDeskHistory, type DeskKind } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const KINDS = ['ticket', 'pass'] as const satisfies readonly DeskKind[];
const WRAP = 'break-words [overflow-wrap:anywhere]';

/** Historial del mostrador (design §7.7): the tickets and passes the desk issued, newest first. Never a code. */
export function DeskHistory() {
  const t = useTranslations('admin.desk.history');
  const tStay = useTranslations('admin.common.status.stay');
  const locale = useLocale() as Locale;
  const headingId = useId();
  const [kind, setKind] = useState<DeskKind | undefined>(undefined);

  const list = usePagedList({
    listId: 'desk-history',
    baseKey: adminKeys.deskHistory(kind),
    fetchPage: ({ cursor, limit, signal }) => listDeskHistory({ kind, cursor, limit, signal }),
  });

  const status = (row: DeskEntry) => (row.kind === 'ticket' ? tStay(row.status as 'entry_pending') : t(`passStatus.${row.status as 'issued'}`));
  const columns: Column<DeskEntry>[] = [
    {
      id: 'at',
      header: t('columns.at'),
      rowHeader: true,
      priority: 1,
      nowrap: true,
      cell: (row) => (
        <span className="tabular-nums">
          {formatDate(row.at, locale)}, {formatClock(row.at, locale)}
        </span>
      ),
    },
    { id: 'kind', header: t('columns.kind'), nowrap: true, cell: (row) => t(`kind.${row.kind}`) },
    { id: 'plate', header: t('columns.plate'), nowrap: true, cell: (row) => <span className="font-bold tabular-nums">{row.plate_display}</span> },
    { id: 'place', header: t('columns.place'), cell: (row) => <span className={WRAP}>{row.place?.name ?? t('noPlace')}</span> },
    { id: 'delivery', header: t('columns.delivery'), nowrap: true, cell: (row) => t(`delivery.${row.delivery}`) },
    { id: 'admin', header: t('columns.admin'), cell: (row) => <span className={WRAP}>{row.issued_by.name}</span> },
    { id: 'status', header: t('columns.status'), nowrap: true, cell: status },
  ];

  return (
    <section aria-labelledby={headingId} className="mt-6 min-w-0 rounded-panel bg-surface p-4 shadow-sm sm:p-6">
      <h2 id={headingId} className="mb-4 text-lg font-semibold">
        {t('title')}
      </h2>
      <DataTable
        caption={t('title')}
        columns={columns}
        rowKey={(row) => `${row.kind}-${row.id}`}
        list={list}
        loadingLabel={t('loading')}
        errorText={t('error')}
        empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
        toolbar={<SelectFilter label={t('filter')} value={kind} onChange={setKind} options={KINDS.map((value) => ({ value, label: t(`kind.${value}`) }))} />}
      />
    </section>
  );
}
