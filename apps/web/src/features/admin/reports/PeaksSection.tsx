'use client';

import type { Peaks } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { KpiCard } from '@/components/admin/KpiCard';
import { Icon } from '@/features/lot/components/icons';
import type { Locale } from '@/i18n/routing';
import { getPeaks } from '../api';
import { adminKeys } from '../keys';
import { REPORT_QUERY } from './HistorySection';
import { ReportError, ReportPanel } from './ReportParts';
import { analyticsSearch, DEFAULT_FILTERS } from './filters';
import type { ReportRange } from './range';

const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function PeaksBody({ peaks }: { peaks: Peaks }) {
  const t = useTranslations('admin.reports.peaks');
  const tr = useTranslations('admin.reports');
  const locale = useLocale() as Locale;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const helpId = useId();

  if (peaks.cells.length === 0 && peaks.times_full === 0) return <p className="text-sm text-ink-muted">{t('empty')}</p>;

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_auto] md:items-start">
      <div className="min-w-0 overflow-x-auto">
        {peaks.cells.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('emptyTable')}</p>
        ) : (
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col" className="px-2 py-1 text-left">{t('rank')}</th>
                <th scope="col" className="px-2 py-1 text-left">{t('period')}</th>
                <th scope="col" className="px-2 py-1 text-right">{t('percent')}</th>
              </tr>
            </thead>
            <tbody>
              {peaks.cells.map((cell) => (
                <tr key={cell.rank} className="border-t border-hairline">
                  <td className="px-2 py-1">{cell.rank}</td>
                  <td className="px-2 py-1">{`${tr(`weekday.${cell.weekday as 1}`)} ${hourText(cell.hour)}–${hourText((cell.hour + 1) % 24)}`}</td>
                  <td className="px-2 py-1 text-right">{tr('percent', { n: number.format(cell.occupancy_pct) })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div aria-describedby={helpId} className="flex max-w-xs min-w-0 flex-col gap-2">
        <KpiCard tone="navy" icon={<Icon name="ban" className="size-8" />} label={t('timesFull')} value={peaks.times_full} />
        <p id={helpId} className="text-sm text-ink-muted">{t('timesFullHelp')}</p>
      </div>
    </div>
  );
}

/** The busiest weekday-hours of the range and how often the lot filled up (§9.4). `csv` is the slot for the download button (Task 13). */
export function PeaksSection({ range, csv }: { range: ReportRange; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.peaks');
  const search = analyticsSearch('peaks', range, DEFAULT_FILTERS.peaks);
  const query = useQuery({
    queryKey: adminKeys.analytics('peaks', search),
    queryFn: ({ signal }) => getPeaks(search, signal),
    ...REPORT_QUERY,
  });

  let body: ReactNode;
  if (query.data) body = <PeaksBody peaks={query.data} />;
  else if (query.isError) body = <ReportError error={query.error} onRetry={() => void query.refetch()} />;
  else body = <div role="status" aria-label={t('loading')} className="h-40 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none" />;

  return (
    <ReportPanel title={t('title')} className="xl:col-span-2" action={csv}>
      {body}
    </ReportPanel>
  );
}
