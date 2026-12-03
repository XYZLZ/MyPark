'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Heatmap } from '@/components/admin/Heatmap';
import { getHeatmap } from '../api';
import { adminKeys } from '../keys';
import { REPORT_QUERY } from './HistorySection';
import { ReportError, ReportPanel } from './ReportParts';
import { FilterRow, HourRange, WeekdayChips } from './FilterControls';
import { analyticsSearch, type HeatmapFilters } from './filters';
import type { ReportRange } from './range';
import { useItemFilters } from './useItemFilters';

/** Average occupancy by weekday and hour over the range (§9.4). `csv` is the slot for the download button (Task 13). */
export function HeatmapSection({ range, filters, csv }: { range: ReportRange; filters: HeatmapFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.heatmap');
  const tf = useTranslations('admin.reports.filters');
  const [draft, setDraft] = useItemFilters('heatmap', filters);
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const search = analyticsSearch('heatmap', range, filters);
  const query = useQuery({
    queryKey: adminKeys.analytics('heatmap', search),
    queryFn: ({ signal }) => getHeatmap(search, signal),
    ...REPORT_QUERY,
  });

  let body: ReactNode;
  if (query.data) body = <Heatmap cells={query.data.cells} view={view} />;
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
      </FilterRow>
      {body}
    </ReportPanel>
  );
}
