'use client';

import { ALERT_KINDS, type AlertKind, type AlertState, type AlertSummary } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { FilterBar } from '@/components/admin/FilterBar';
import { LoadMore } from '@/components/admin/LoadMore';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listAlerts, type AlertFilters } from '../api';
import { adminKeys } from '../keys';
import { alertTitleKey, groupAlerts } from './alert-copy';

const STATES = ['open', 'resolved'] as const satisfies readonly AlertState[];
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
const TAB =
  'min-h-11 rounded-control px-4 text-sm font-semibold outline-none ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
const ROW = 'flex flex-col gap-1 border-b border-hairline py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4';

type UiFilters = { state: AlertState; kind?: string };

/** What the URL carries: values the API would answer 422 for are left out. */
function filtersFromUrl(params: URLSearchParams): UiFilters {
  return {
    state: STATES.find((value) => value === params.get('state')) ?? 'open',
    kind: ALERT_KINDS.find((value) => value === params.get('kind')),
  };
}

/** Alertas (§9.4): open alerts grouped by kind, or the resolved history, with the state and kind in the URL. */
export function AlertsList() {
  const t = useTranslations('admin.alerts');
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const urlKey = search.toString();
  const [filters, setFilters] = useState<UiFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the controls: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const request: AlertFilters = { state: filters.state, kind: filters.kind as AlertKind | undefined };
  const query = useInfiniteQuery({
    queryKey: adminKeys.alerts(request),
    queryFn: ({ pageParam, signal }) => listAlerts({ ...request, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AlertSummary>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];

  function pickState(next: AlertState) {
    const params = new URLSearchParams(urlKey);
    if (next === 'open') params.delete('state');
    else params.set('state', next);
    params.delete('cursor');
    const qs = params.toString();
    router.replace(qs === '' ? pathname : `${pathname}?${qs}`);
    setFilters({ ...filters, state: next });
  }

  let body: ReactNode;
  if (query.status === 'pending') body = <Loading />;
  else if (query.status === 'error' && items.length === 0) body = <LoadError onRetry={() => void query.refetch()} />;
  else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t(filters.state === 'open' ? 'emptyOpen' : 'emptyResolved')}</p>;
  else {
    body = (
      <>
        {query.isFetchNextPageError ? <LoadError onRetry={() => void query.fetchNextPage()} /> : null}
        {filters.state === 'open' ? <OpenGroups items={items} /> : <ResolvedRows items={items} />}
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <div role="group" aria-label={t('state.label')} className="mb-4 flex gap-2">
        {STATES.map((state) => {
          const active = filters.state === state;
          return (
            <button
              key={state}
              type="button"
              aria-pressed={active}
              onClick={() => pickState(state)}
              className={`${TAB} ${active ? 'bg-brand-navy text-white' : 'bg-surface text-brand-navy shadow-sm'}`}
            >
              {t(`state.${state}`)}
            </button>
          );
        })}
      </div>
      <FilterBar<UiFilters>
        fields={[
          { name: 'kind', label: t('filters.kind'), kind: 'select', options: ALERT_KINDS.map((kind) => ({ value: kind, label: t(`groups.${kind}`) })) },
        ]}
        value={filters}
        onChange={setFilters}
      />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function OpenGroups({ items }: { items: AlertSummary[] }) {
  const t = useTranslations('admin.alerts');
  return (
    <div className="flex flex-col gap-6">
      {groupAlerts(items).map((group) => (
        <section key={group.kind} aria-labelledby={`alerts-${group.kind}`}>
          <h2 id={`alerts-${group.kind}`} className="mb-1 text-base font-bold text-ink">
            {t(`groups.${group.kind}`)} <span className="font-normal text-ink-muted">({group.rows.length})</span>
          </h2>
          <ul>
            {group.rows.map((row) => (
              <AlertRow key={row.id} row={row} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ResolvedRows({ items }: { items: AlertSummary[] }) {
  return (
    <ul>
      {items.map((row) => (
        <AlertRow key={row.id} row={row} resolved />
      ))}
    </ul>
  );
}

function AlertRow({ row, resolved = false }: { row: AlertSummary; resolved?: boolean }) {
  const t = useTranslations();
  const tAlerts = useTranslations('admin.alerts');
  const locale = useLocale() as Locale;
  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;
  return (
    <li className={ROW}>
      <Link href={`/admin/alerts/${row.id}`} className={LINK}>
        {t(alertTitleKey(row.kind, row.reason))}
      </Link>
      <div className="min-w-0 text-sm text-ink-muted tabular-nums">
        <p>{tAlerts('opened', { at: when(row.opened_at) })}</p>
        {resolved && row.resolved_at ? (
          <p>
            <span className="break-words [overflow-wrap:anywhere]">{row.resolved_by ? tAlerts('resolvedBy', { email: row.resolved_by.email }) : tAlerts('resolvedAuto')}</span>
            {' · '}
            {when(row.resolved_at)}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function Loading() {
  const t = useTranslations('admin.alerts');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.alerts');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
