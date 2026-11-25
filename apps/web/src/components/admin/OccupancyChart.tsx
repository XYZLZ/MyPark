'use client';

import type { OccupancyPoint } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { Area, AreaChart, CartesianGrid, Line, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { formatClock } from '@/lib/format/time';
import type { Locale } from '@/i18n/routing';

type Props = {
  points: OccupancyPoint[];
  /** Name of the capacity series, shown in the table header and the chart legend text. */
  capacityLabel: string;
  view: 'chart' | 'table';
};

// Colors come only from design tokens; the chart is decorative and the table is the accessible form.
const INK = 'var(--color-brand-navy)';
const CAPACITY = 'var(--color-status-closed)';
const GRID = 'var(--color-status-closed-tint)';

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

/** Today's occupied spaces against effective capacity. `view="table"` is the accessible fallback. */
export function OccupancyChart({ points, capacityLabel, view }: Props) {
  const t = useTranslations('admin.occupancy');
  const locale = useLocale() as Locale;

  if (points.length === 0) {
    return <p className="text-sm text-ink-muted">{t('empty')}</p>;
  }

  const rows = points.map((point) => ({ ...point, time: formatClock(point.at, locale) }));

  if (view === 'table') {
    return (
      <table className="w-full text-sm">
        <caption className="sr-only">{t('title')}</caption>
        <thead>
          <tr>
            <th scope="col" className="text-left">{t('time')}</th>
            <th scope="col" className="text-right">{t('occupied')}</th>
            <th scope="col" className="text-right">{capacityLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.at}>
              <th scope="row" className="text-left font-normal">{row.time}</th>
              <td className="text-right tabular-nums">{row.occupied}</td>
              <td className="text-right tabular-nums">{row.effective_capacity}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // Recharts finds its series by walking the direct children with react-is 17, which does not see
  // through Fragments: never wrap chart children (Area, Line, Cell…) in a Fragment, or they vanish.
  return (
    <div>
      <ul className="m-0 mb-2 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-sm text-ink">
        <Key stroke={INK} label={t('occupied')} />
        <Key stroke={CAPACITY} dashed label={capacityLabel} />
      </ul>
      <div aria-hidden="true" className="h-60 w-full" data-testid="occupancy-chart">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 240 }}>
          <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="time" stroke={CAPACITY} tick={{ fill: CAPACITY, fontSize: 12 }} />
            <YAxis allowDecimals={false} stroke={CAPACITY} tick={{ fill: CAPACITY, fontSize: 12 }} />
            <Area
              type="monotone"
              dataKey="occupied"
              name={t('occupied')}
              stroke={INK}
              strokeWidth={2}
              fill={INK}
              fillOpacity={0.15}
              isAnimationActive={false}
            />
            <Line
              type="stepAfter"
              dataKey="effective_capacity"
              name={capacityLabel}
              stroke={CAPACITY}
              strokeWidth={2}
              strokeDasharray="6 4"
              dot={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
