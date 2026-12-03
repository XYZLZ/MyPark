'use client';

import type { AnalyticsTable } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { CsvButton } from './CsvButton';
import { HeatmapSection } from './HeatmapSection';
import { HistorySection } from './HistorySection';
import { ReservationsSection, RevenueSection } from './MetricsSection';
import { PeaksSection } from './PeaksSection';
import { RangePicker } from './RangePicker';
import { analyticsSearch, filtersFromSearchParams } from './filters';
import { lotToday, rangeFromSearchParams } from './range';

/** Reportes (§9.4, U3): the range lives in the URL. Sections stack on one column and pair up at 1280 px. */
export function ReportsPage() {
  const t = useTranslations('admin.reports');
  const [today] = useState(() => lotToday(new Date()));
  const urlKey = useSearchParams().toString();
  const params = new URLSearchParams(urlKey);
  const range = rangeFromSearchParams(params, today);
  // Parsed once: each section and its CSV button get the same value, so a download is exactly what the view shows.
  const filters = filtersFromSearchParams(params, range);
  const csv = <T extends AnalyticsTable>(table: T) => <CsvButton table={table} search={analyticsSearch(table, range, filters[table])} />;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title={t('title')} />
      {/* Keyed by the range, so a custom draft always starts from what the URL says. */}
      <RangePicker key={`${range.preset}:${range.from}:${range.to}`} value={range} today={today} />
      <div data-testid="reports-grid" className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <HistorySection range={range} filters={filters.occupancy} csv={csv('occupancy')} />
        <HeatmapSection range={range} filters={filters.heatmap} csv={csv('heatmap')} />
        <PeaksSection range={range} filters={filters.peaks} csv={csv('peaks')} />
        <ReservationsSection range={range} filters={filters.reservations} csv={csv('reservations')} />
        <RevenueSection range={range} filters={filters.revenue} csv={csv('revenue')} />
      </div>
    </div>
  );
}
