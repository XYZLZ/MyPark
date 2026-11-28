'use client';

import { ALERT_KINDS, type AlertKind, type AlertState, type AlertSummary } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { DataTable, type Column } from '@/components/admin/DataTable';
import { FilterBar } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listAlerts, type AlertFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { alertTitleKey } from './alert-copy';

const STATES = ['open', 'resolved'] as const satisfies readonly AlertState[];
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
const TAB =
  'min-h-11 rounded-control px-4 text-sm font-semibold outline-none ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

type UiFilters = { state: AlertState; kind?: string };

/** What the URL carries: values the API would answer 422 for are left out. */
function filtersFromUrl(params: URLSearchParams): UiFilters {
  return {
    state: STATES.find((value) => value === params.get('state')) ?? 'open',
    kind: ALERT_KINDS.find((value) => value === params.get('kind')),
  };
}

/** Alertas (§9.4): the open alerts or the resolved history in one paged table, with the state and kind in the URL. */
export function AlertsList() {
  const t = useTranslations('admin.alerts');
  const tAll = useTranslations();
  const locale = useLocale() as Locale;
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
  const list = usePagedList({
    listId: 'alerts',
    // Under `adminKeys.alertsAll`, so an `alerts` frame from the admin stream refreshes the shown page.
    baseKey: adminKeys.alerts(request),
    fetchPage: ({ cursor, limit, signal }) => listAlerts({ ...request, cursor, limit, signal }),
  });

  function pickState(next: AlertState) {
    const params = new URLSearchParams(urlKey);
    if (next === 'open') params.delete('state');
    else params.set('state', next);
    params.delete('cursor');
    const qs = params.toString();
    router.replace(qs === '' ? pathname : `${pathname}?${qs}`);
    setFilters({ ...filters, state: next });
  }

  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;
  const columns: Column<AlertSummary>[] = [
    { id: 'type', header: t('columns.type'), nowrap: true, cell: (row) => t(`groups.${row.kind}`) },
    {
      id: 'reason',
      header: t('columns.reason'),
      rowHeader: true,
      priority: 1,
      cell: (row) => (
        <Link href={`/admin/alerts/${row.id}`} className={LINK}>
          {tAll(alertTitleKey(row.kind, row.reason))}
        </Link>
      ),
    },
    { id: 'opened', header: t('columns.opened'), nowrap: true, cell: (row) => <span className="tabular-nums">{when(row.opened_at)}</span> },
  ];
  if (filters.state === 'resolved') {
    columns.push({
      id: 'resolved',
      header: t('columns.resolved'),
      cell: (row) =>
        row.resolved_at ? (
          <span className="tabular-nums">
            <span className="break-words [overflow-wrap:anywhere]">
              {row.resolved_by ? t('resolvedBy', { email: row.resolved_by.email }) : t('resolvedAuto')}
            </span>
            {' · '}
            {when(row.resolved_at)}
          </span>
        ) : null,
    });
  }

  const toolbar = (
    <div className="flex min-w-0 flex-col gap-4">
      <div role="group" aria-label={t('state.label')} className="flex gap-2">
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
    </div>
  );

  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('title')}
          columns={columns}
          rowKey={(row) => row.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t(filters.state === 'open' ? 'emptyOpen' : 'emptyResolved')}</p>}
          toolbar={toolbar}
        />
      </section>
    </div>
  );
}
