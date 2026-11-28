'use client';

import type { AdminLot, ApiError, LotClosure } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type KeyboardEvent } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { cancelClosure, endClosure, listClosures, type ClosureState } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { ScheduleClosureForm } from './ScheduleClosureForm';

const TABS = ['upcoming', 'active', 'past'] as const satisfies readonly ClosureState[];

const when = (at: string, locale: Locale) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;

/** The lot's state, "Reabrir ahora", the schedule form and the closures by state (M4-38). */
export function Closures({ lot }: { lot: AdminLot }) {
  const t = useTranslations('admin.lot.closures');
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const [reopening, setReopening] = useState(false);
  const closure = lot.active_closure;

  let status = t('status.open');
  if (lot.status === 'closed') {
    if (!closure) status = t('status.closedHours');
    else status = closure.ends_at ? t('status.closedUntil', { at: when(closure.ends_at, locale) }) : t('status.closedOpenEnded');
  }

  const end = useMutation<LotClosure, ApiError, string>({
    mutationFn: (reason) => endClosure(closure!.id, reason),
    onSuccess: () => {
      refreshAfterChange(queryClient);
      setReopening(false);
    },
  });

  return (
    <section aria-labelledby="closures-heading" className="flex flex-col gap-4">
      <h2 id="closures-heading" className="text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel bg-surface p-5 shadow-sm">
        <p role="status" className="text-lg font-semibold text-ink">
          {status}
        </p>
        {closure ? (
          <Button variant="outline" onClick={() => setReopening(true)}>
            {t('reopen.open')}
          </Button>
        ) : null}
      </div>
      {reopening && closure ? (
        <ReasonDialog
          title={t('reopen.title')}
          consequence={t('reopen.consequence')}
          confirmLabel={t('reopen.confirm')}
          onConfirm={(reason) => end.mutate(reason)}
          onClose={() => {
            end.reset();
            setReopening(false);
          }}
          pending={end.isPending}
          error={end.error}
        />
      ) : null}
      <ScheduleClosureForm />
      <ClosureList />
    </section>
  );
}

function refreshAfterChange(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: adminKeys.lot });
  void queryClient.invalidateQueries({ queryKey: adminKeys.closuresAll });
  void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
}

function ClosureList() {
  const t = useTranslations('admin.lot.closures');
  const locale = useLocale() as Locale;
  const [state, setState] = useState<ClosureState>('upcoming');
  const [cancelling, setCancelling] = useState<LotClosure | null>(null);
  const queryClient = useQueryClient();
  const list = usePagedList({
    listId: 'closures',
    baseKey: adminKeys.closures(state),
    fetchPage: ({ cursor, limit, signal }) => listClosures(state, cursor, limit, signal),
  });
  const cancel = useMutation<LotClosure, ApiError, string>({
    mutationFn: (reason) => cancelClosure(cancelling!.id, reason),
    onSuccess: () => {
      refreshAfterChange(queryClient);
      setCancelling(null);
    },
  });

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(state) + step + TABS.length) % TABS.length]!;
    setState(next);
    document.getElementById(`closures-tab-${next}`)?.focus();
  }

  const columns: Column<LotClosure>[] = [
    { id: 'starts', header: t('table.starts'), rowHeader: true, priority: 1, nowrap: true, cell: (closure) => <span className="tabular-nums">{when(closure.starts_at, locale)}</span> },
    {
      id: 'ends',
      header: t('table.ends'),
      nowrap: true,
      cell: (closure) => <span className="tabular-nums">{closure.ends_at ? when(closure.ends_at, locale) : t('until')}</span>,
    },
    { id: 'reason', header: t('table.reason'), cell: (closure) => <span className="break-words">{closure.reason}</span> },
    { id: 'status', header: t('table.status'), cell: (closure) => <AdminStatusPill kind="closure" status={closure.state} /> },
  ];

  // Only an upcoming closure can be cancelled; the other tabs have no actions column.
  const actionProps =
    state === 'upcoming'
      ? {
          actions: (closure: LotClosure): RowAction[] => [{ id: 'cancel', label: t('cancel.open'), onSelect: () => setCancelling(closure) }],
          actionsName: (closure: LotClosure) => closure.reason,
        }
      : {};

  return (
    <div className="rounded-panel bg-surface p-5 shadow-sm">
      <div role="tablist" aria-label={t('tabs.label')} onKeyDown={onKeyDown} className="mb-4 flex gap-2">
        {TABS.map((tab) => (
          <button
            key={tab}
            id={`closures-tab-${tab}`}
            type="button"
            role="tab"
            aria-selected={state === tab}
            aria-controls="closures-panel"
            tabIndex={state === tab ? 0 : -1}
            onClick={() => setState(tab)}
            className={`min-h-11 rounded-control px-4 text-sm font-bold outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)] ${
              state === tab ? 'bg-brand-navy text-white' : 'bg-brand-sky text-brand-navy'
            }`}
          >
            {t(`tabs.${tab}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="closures-panel" aria-labelledby={`closures-tab-${state}`}>
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(closure) => closure.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          {...actionProps}
        />
      </div>
      {cancelling ? (
        <ReasonDialog
          title={t('cancel.title')}
          consequence={t('cancel.consequence')}
          confirmLabel={t('cancel.confirm')}
          onConfirm={(reason) => cancel.mutate(reason)}
          onClose={() => {
            cancel.reset();
            setCancelling(null);
          }}
          pending={cancel.isPending}
          error={cancel.error}
        />
      ) : null}
    </div>
  );
}
