'use client';

import { ApiError, PASS_STATUSES, type OverflowPass, type OverflowPlace } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { SelectFilter } from '@/components/admin/SelectFilter';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listPlacePasses, voidOverflowPass, type PassStatusFilter } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';

const WRAP = 'break-words [overflow-wrap:anywhere]';
const VOIDABLE: ReadonlySet<OverflowPass['status']> = new Set(['issued', 'inside']);

function VoidPassDialog({ pass, onClose }: { pass: OverflowPass; onClose: () => void }) {
  const t = useTranslations('admin.places.passes.void');
  const queryClient = useQueryClient();
  // A refusal (already exited, not found) means the list changed under the admin: read it again, counts included.
  const refresh = () => void queryClient.invalidateQueries({ queryKey: adminKeys.placesAll });
  const mutation = useMutation<OverflowPass, ApiError, string>({
    mutationFn: (reason) => voidOverflowPass(pass.id, reason),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (error) => {
      if (error.code !== 'validation.failed' && error.code !== 'admin.reason_required') refresh();
    },
  });
  return (
    <ReasonDialog
      title={t('title')}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

/** The passes of one place, newest first. A retired place keeps its list and the void action: passes inside it still need closing. */
export function PlacePasses({ place }: { place: OverflowPlace }) {
  const t = useTranslations('admin.places.passes');
  const locale = useLocale() as Locale;
  const [status, setStatus] = useState<PassStatusFilter | undefined>(undefined);
  const [voiding, setVoiding] = useState<OverflowPass | null>(null);

  const list = usePagedList({
    listId: 'place-passes',
    baseKey: adminKeys.placePasses(place.id, status),
    fetchPage: ({ cursor, limit, signal }) => listPlacePasses(place.id, { status, cursor, limit, signal }),
  });

  const when = (at: string) => (
    <span className="tabular-nums">
      {formatDate(at, locale)}, {formatClock(at, locale)}
    </span>
  );
  const columns: Column<OverflowPass>[] = [
    { id: 'issued', header: t('columns.issuedAt'), nowrap: true, priority: 3, cell: (row) => when(row.issued_at) },
    { id: 'plate', header: t('columns.plate'), rowHeader: true, priority: 1, nowrap: true, cell: (row) => <span className="font-bold tabular-nums">{row.plate_display}</span> },
    { id: 'delivery', header: t('columns.delivery'), nowrap: true, cell: (row) => t(`delivery.${row.delivery}`) },
    { id: 'expires', header: t('columns.expiresAt'), nowrap: true, cell: (row) => when(row.expires_at) },
    { id: 'status', header: t('columns.status'), nowrap: true, cell: (row) => t(`status.${row.status}`) },
    { id: 'by', header: t('columns.issuedBy'), cell: (row) => <span className={WRAP}>{row.issued_by.name}</span> },
  ];

  return (
    <section aria-labelledby="place-passes-heading" className="min-w-0 rounded-panel bg-surface p-4 shadow-sm sm:p-6">
      <h2 id="place-passes-heading" className="mb-4 text-lg font-semibold">
        {t('title')}
      </h2>
      <DataTable
        caption={t('caption', { name: place.name })}
        columns={columns}
        rowKey={(row) => row.id}
        list={list}
        loadingLabel={t('loading')}
        errorText={t('error')}
        empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
        toolbar={<SelectFilter label={t('filter')} value={status} onChange={setStatus} options={PASS_STATUSES.map((value) => ({ value, label: t(`status.${value}`) }))} />}
        actions={(row): RowAction[] => (VOIDABLE.has(row.status) ? [{ id: 'void', label: t('void.action'), tone: 'danger', onSelect: () => setVoiding(row) }] : [])}
        actionsName={(row) => row.plate_display}
      />
      {voiding ? <VoidPassDialog key={voiding.id} pass={voiding} onClose={() => setVoiding(null)} /> : null}
    </section>
  );
}
