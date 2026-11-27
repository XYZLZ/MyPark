'use client';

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
import { lotToday, rangeFromSearchParams } from './range';

/** Reportes (§9.4, U3): the range lives in the URL. Sections stack on one column and pair up at 1280 px. */
export function ReportsPage() {
  const t = useTranslations('admin.reports');
  const [today] = useState(() => lotToday(new Date()));
  const urlKey = useSearchParams().toString();
  const range = rangeFromSearchParams(new URLSearchParams(urlKey), today);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title={t('title')} />
      {/* Keyed by the range, so a custom draft always starts from what the URL says. */}
      <RangePicker key={`${range.preset}:${range.from}:${range.to}`} value={range} today={today} />
      <div data-testid="reports-grid" className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <HistorySection range={range} csv={<CsvButton table="occupancy" range={range} />} />
        <HeatmapSection range={range} csv={<CsvButton table="heatmap" range={range} />} />
        <PeaksSection range={range} csv={<CsvButton table="peaks" range={range} />} />
        <ReservationsSection range={range} csv={<CsvButton table="reservations" range={range} />} />
        <RevenueSection range={range} csv={<CsvButton table="revenue" range={range} />} />
      </div>
    </div>
  );
}
