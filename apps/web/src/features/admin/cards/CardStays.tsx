'use client';

import type { AdminStay } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listCardStays } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** The stays one employee card has made (M4-29), newest first, each linking to its detail. */
export function CardStays({ cardId, holder }: { cardId: string; holder: string }) {
  const t = useTranslations('admin.cards.stays');
  const tStays = useTranslations('admin.stays.table');
  const locale = useLocale() as Locale;
  const list = usePagedList({
    listId: 'cardStays',
    baseKey: adminKeys.cardStays(cardId),
    fetchPage: ({ cursor, limit, signal }) => listCardStays(cardId, cursor, limit, signal),
  });

  const columns: Column<AdminStay>[] = [
    {
      id: 'code',
      header: tStays('code'),
      rowHeader: true,
      priority: 1,
      cell: (s) => (
        <Link href={`/admin/stays/${s.id}`} className={LINK}>
          {s.id.slice(0, 8)}
        </Link>
      ),
    },
    {
      id: 'entered',
      header: tStays('entered'),
      nowrap: true,
      cell: (s) => (
        <span className="tabular-nums">
          {s.entered_at ? `${formatDate(s.entered_at, locale)}, ${formatClock(s.entered_at, locale)}` : '—'}
        </span>
      ),
    },
    {
      id: 'status',
      header: tStays('status'),
      cell: (s) => <AdminStatusPill kind="stay" status={s.status} />,
    },
  ];

  return (
    <div>
      <h3 className="mb-2 text-sm font-bold text-brand-navy">{t('title', { name: holder })}</h3>
      <DataTable
        caption={t('caption')}
        columns={columns}
        rowKey={(s) => s.id}
        list={list}
        minWidth="min-w-120"
        loadingLabel={t('loading')}
        errorText={t('error')}
        empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
      />
    </div>
  );
}
