'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { ANALYTICS_BUCKETS, type AnalyticsBucket } from '@mypark/contracts';
import { HistoryChart } from '@/components/admin/HistoryChart';
import { getOccupancy } from '../api';
import { adminKeys } from '../keys';
import { ReportError, ReportPanel } from './ReportParts';
import { ChoiceSelect, FilterRow, HourRange, WeekdayChips } from './FilterControls';
import { analyticsSearch, bucketAllowed, rangeDays, type OccupancyFilters } from './filters';
import type { ReportRange } from './range';
import { useItemFilters } from './useItemFilters';

/** A 429 or a validation error will not heal by asking again at once; Reintentar asks when the person wants (A24). */
export const REPORT_QUERY = { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: false } as const;

/** Occupancy history over the range (§9.4). `csv` is the slot for the download button (Task 13). */
export function HistorySection({ range, filters, csv }: { range: ReportRange; filters: OccupancyFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.history');
  const tf = useTranslations('admin.reports.filters');
  const [draft, setDraft] = useItemFilters('occupancy', filters);
  const days = rangeDays(range);
  const [view, setView] = useState<'chart' | 'table'>('chart');
  // The request follows the URL value, never the draft, so a burst of changes is one request.
  const search = analyticsSearch('occupancy', range, filters);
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
      <FilterRow>
        <WeekdayChips label={tf('weekdays')} value={draft.weekdays} onChange={(weekdays) => setDraft({ ...draft, weekdays })} />
        <HourRange from={draft.hourFrom} to={draft.hourTo} onChange={(hourFrom, hourTo) => setDraft({ ...draft, hourFrom, hourTo })} />
        <ChoiceSelect<'auto' | AnalyticsBucket>
          label={tf('bucket')}
          value={draft.bucket ?? 'auto'}
          onChange={(bucket) => setDraft({ ...draft, bucket: bucket === 'auto' ? null : bucket })}
          options={[
            { value: 'auto', label: tf('bucketOption.auto') },
            ...ANALYTICS_BUCKETS.map((bucket) => {
              const allowed = bucketAllowed(bucket, days);
              return { value: bucket, label: tf(`bucketOption.${bucket}`), disabled: !allowed, hint: allowed ? undefined : tf('bucketTooFine') };
            }),
          ]}
        />
      </FilterRow>
      {body}
    </ReportPanel>
  );
}
