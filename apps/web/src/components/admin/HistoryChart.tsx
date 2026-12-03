'use client';

import type { OccupancyHistory } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { Area, AreaChart, CartesianGrid, Line, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { formatClock, formatDayMonth } from '@/lib/format/time';
import type { Locale } from '@/i18n/routing';

type Props = { history: OccupancyHistory; view: 'chart' | 'table' };

export type HistoryRow = { at: number; label: string; occupied: number | null; capacity: number | null };

const STEP_MS = { '5m': 300_000, '1h': 3_600_000, '1d': 86_400_000, '1w': 604_800_000 } as const;

// Colors come only from design tokens; the chart is decorative and the table is the accessible form.
const INK = 'var(--color-brand-navy)';
const CAPACITY = 'var(--color-status-closed)';
const GRID = 'var(--color-status-closed-tint)';

function labelFor(at: number, granularity: OccupancyHistory['granularity'], locale: Locale): string {
  if (granularity === '5m') return formatClock(at, locale);
  if (granularity === '1d' || granularity === '1w') return formatDayMonth(at, locale);
  return `${formatDayMonth(at, locale)} ${formatClock(at, locale)}`;
}

/**
 * One row per bucket, with a null row after any bucket whose successor is more than one step away:
 * the server leaves empty buckets out (A4), and a line drawn across them would invent data.
 */
export function historyRows(history: OccupancyHistory, locale: Locale): HistoryRow[] {
  const step = STEP_MS[history.granularity];
  const rows: HistoryRow[] = [];
  let previous: number | null = null;
  for (const point of history.points) {
    const at = Date.parse(point.bucket_start);
    if (previous !== null && at - previous > step) {
      const gap = previous + step;
      rows.push({ at: gap, label: labelFor(gap, history.granularity, locale), occupied: null, capacity: null });
    }
    rows.push({ at, label: labelFor(at, history.granularity, locale), occupied: point.occupied_avg, capacity: point.effective_capacity_avg });
    previous = at;
  }
  return rows;
}

/** A legend key: a short line in the series stroke. The text beside it stays in ink (dataviz: text never wears the series color). */
function Key({ stroke, dashed, label }: { stroke: string; dashed?: boolean; label: string }) {
  return (
    <li className="inline-flex items-center gap-2">
      <svg aria-hidden="true" viewBox="0 0 24 4" className="h-1 w-6 shrink-0">
        <line x1="0" y1="2" x2="24" y2="2" stroke={stroke} strokeWidth={3} strokeDasharray={dashed ? '6 4' : undefined} />
      </svg>
      {label}
    </li>
  );
}

/** Average occupancy over a range (§9.4). `view="table"` is the accessible fallback and lists every bucket. */
export function HistoryChart({ history, view }: Props) {
  const t = useTranslations('admin.reports.history');
  const locale = useLocale() as Locale;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });

  if (history.points.length === 0) return <p className="text-sm text-ink-muted">{t('empty')}</p>;

  if (view === 'table') {
    return (
      <div className="max-h-96 overflow-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr>
              <th scope="col" className="text-left">{t('time')}</th>
              <th scope="col" className="text-right">{t('occupied')}</th>
              <th scope="col" className="text-right">{t('available')}</th>
              <th scope="col" className="text-right">{t('capacity')}</th>
              <th scope="col" className="text-right">{t('percent')}</th>
              <th scope="col" className="text-right">{t('samples')}</th>
            </tr>
          </thead>
          <tbody>
            {history.points.map((point) => (
              <tr key={point.bucket_start}>
                <th scope="row" className="text-left font-normal">{labelFor(Date.parse(point.bucket_start), history.granularity, locale)}</th>
                <td className="text-right tabular-nums">{number.format(point.occupied_avg)}</td>
                <td className="text-right tabular-nums">{number.format(point.available_avg)}</td>
                <td className="text-right tabular-nums">{number.format(point.effective_capacity_avg)}</td>
                <td className="text-right tabular-nums">{point.occupancy_pct === null ? '—' : `${number.format(point.occupancy_pct)} %`}</td>
                <td className="text-right tabular-nums">{number.format(point.samples)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const rows = historyRows(history, locale);

  // Recharts finds its series by walking the direct children, which does not see through Fragments.
  return (
    <div>
      <ul className="m-0 mb-2 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-sm text-ink">
        <Key stroke={INK} label={t('occupied')} />
        <Key stroke={CAPACITY} dashed label={t('capacity')} />
      </ul>
      <div aria-hidden="true" className="h-60 w-full" data-testid="history-chart">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 240 }}>
          <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" stroke={CAPACITY} tick={{ fill: CAPACITY, fontSize: 12 }} minTickGap={24} />
            <YAxis allowDecimals={false} stroke={CAPACITY} tick={{ fill: CAPACITY, fontSize: 12 }} />
            <Area
              type="monotone"
              dataKey="occupied"
              name={t('occupied')}
              stroke={INK}
              strokeWidth={2}
              fill={INK}
              fillOpacity={0.15}
              connectNulls={false}
              isAnimationActive={false}
            />
            <Line
              type="stepAfter"
              dataKey="capacity"
              name={t('capacity')}
              stroke={CAPACITY}
              strokeWidth={2}
              strokeDasharray="6 4"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
