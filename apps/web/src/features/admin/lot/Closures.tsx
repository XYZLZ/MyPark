'use client';

import type { AdminLot, ApiError, LotClosure } from '@mypark/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { LoadMore } from '@/components/admin/LoadMore';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { cancelClosure, endClosure, listClosures, type ClosureState } from '../api';
import { adminKeys } from '../keys';
import { ScheduleClosureForm } from './ScheduleClosureForm';

const TABS = ['upcoming', 'active', 'past'] as const satisfies readonly ClosureState[];
const COLUMNS = ['starts', 'ends', 'reason', 'status', 'actions'] as const;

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
  const [state, setState] = useState<ClosureState>('upcoming');
  const [cancelling, setCancelling] = useState<LotClosure | null>(null);
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: adminKeys.closures(state),
    queryFn: ({ pageParam, signal }) => listClosures(state, pageParam, undefined, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  const cancel = useMutation<LotClosure, ApiError, string>({
    mutationFn: (reason) => cancelClosure(cancelling!.id, reason),
    onSuccess: () => {
      refreshAfterChange(queryClient);
      setCancelling(null);
    },
  });

  const byId = new Map<string, LotClosure>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(state) + step + TABS.length) % TABS.length]!;
    setState(next);
    document.getElementById(`closures-tab-${next}`)?.focus();
  }

  let body: ReactNode;
  if (query.status === 'pending') {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  } else if (query.status === 'error' && items.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  else {
    body = (
      <>
        <ClosuresTable items={items} onCancel={state === 'upcoming' ? setCancelling : undefined} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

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
        {body}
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

function ClosuresTable({ items, onCancel }: { items: LotClosure[]; onCancel?: (closure: LotClosure) => void }) {
  const t = useTranslations('admin.lot.closures');
  const locale = useLocale() as Locale;
  const columns = onCancel ? COLUMNS : COLUMNS.filter((column) => column !== 'actions');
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
            {columns.map((column) => (
              <th key={column} scope="col" className="whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy">
                {t(`table.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((closure) => (
            <tr key={closure.id} className="border-b border-hairline align-middle">
              <td className="whitespace-nowrap p-2.5 tabular-nums">{when(closure.starts_at, locale)}</td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">{closure.ends_at ? when(closure.ends_at, locale) : t('until')}</td>
              <td className="p-2.5">{closure.reason}</td>
              <td className="p-2.5">
                <AdminStatusPill kind="closure" status={closure.state} />
              </td>
              {onCancel ? (
                <td className="p-2.5">
                  <Button variant="outline" onClick={() => onCancel(closure)}>
                    {t('cancel.open')}
                  </Button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
