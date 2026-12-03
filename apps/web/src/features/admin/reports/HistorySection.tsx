'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { HistoryChart } from '@/components/admin/HistoryChart';
import { getOccupancy } from '../api';
import { adminKeys } from '../keys';
import { ReportError, ReportPanel } from './ReportParts';
import { analyticsSearch, DEFAULT_FILTERS } from './filters';
import type { ReportRange } from './range';

/** A 429 or a validation error will not heal by asking again at once; Reintentar asks when the person wants (A24). */
export const REPORT_QUERY = { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: false } as const;

/** Occupancy history over the range (§9.4). `csv` is the slot for the download button (Task 13). */
export function HistorySection({ range, csv }: { range: ReportRange; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.history');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const search = analyticsSearch('occupancy', range, DEFAULT_FILTERS.occupancy);
  const query = useQuery({
    queryKey: adminKeys.analytics('occupancy', search),
    queryFn: ({ signal }) => getOccupancy(search, signal),
    ...REPORT_QUERY,
  });

  let body: ReactNode;
  if (query.data) body = <HistoryChart history={query.data} view={view} />;
  else if (query.isError) body = <ReportError error={query.error} onRetry={() => void query.refetch()} />;
  else body = <div role="status" aria-label={t('loading')} className="h-60 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none" />;

  return (
    <ReportPanel
      title={t('title')}
      className="xl:col-span-2"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t('view')} className="inline-flex gap-1 rounded-full bg-surface-sunken p-1">
            {(['chart', 'table'] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className={`h-9 rounded-full px-4 text-sm font-semibold outline-none focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)] ${
                  view === option ? 'bg-brand-navy text-brand-primary-contrast' : 'text-brand-navy hover:bg-brand-sky'
                }`}
              >
                {t(option)}
              </button>
            ))}
          </div>
          {csv}
        </div>
      }
    >
      {body}
    </ReportPanel>
  );
}
