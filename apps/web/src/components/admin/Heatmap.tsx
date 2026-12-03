'use client';

import type { HeatmapCell } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';

type Props = { cells: HeatmapCell[]; view: 'chart' | 'table' };

export type HeatmapBin = 0 | 1 | 2 | 3 | 4;

/** `[0,20) → 0` ... `[80,100] → 4`; no data → null. */
export function heatmapBin(pct: number | null): HeatmapBin | null {
  if (pct === null) return null;
  return Math.min(4, Math.max(0, Math.floor(pct / 20))) as HeatmapBin;
}

// U1 as amended by F5: share of navy mixed over the surface. Bin 3 went from 66 to 70 so white text reaches 4.5:1.
const BIN_MIX = [12, 30, 48, 70, 84] as const;
const BIN_RANGE = [
  [0, 20],
  [20, 40],
  [40, 60],
  [60, 80],
  [80, 100],
] as const;
const mix = (bin: HeatmapBin) => `color-mix(in oklab, var(--color-brand-navy) ${BIN_MIX[bin]}%, var(--color-surface))`;
/** Ink on the three light bins, the contrast color on the two dark ones. */
const textClass = (bin: HeatmapBin) => (bin >= 3 ? 'fill-brand-primary-contrast' : 'fill-ink');

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const LEFT = 30;
const TOP = 16;
const CELL_W = 20;
const CELL_H = 24;
const WIDTH = LEFT + 24 * CELL_W;
const HEIGHT = TOP + 7 * CELL_H;

const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const ring = 'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** Average occupancy by weekday (Lun..Dom) and lot-local hour (§9.4). `view="table"` is the accessible form. */
export function Heatmap({ cells, view }: Props) {
  const t = useTranslations('admin.reports.heatmap');
  const tr = useTranslations('admin.reports');
  const locale = useLocale() as Locale;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const day = (weekday: number) => tr(`weekday.${weekday as 1}`);

  const byKey = new Map(cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell]));
  const cellAt = (weekday: number, hour: number) => byKey.get(`${weekday}:${hour}`);

  if (view === 'table') {
    return (
      <div role="region" aria-label={t('tableRegion')} tabIndex={0} className={`overflow-x-auto rounded-sm outline-none ${ring}`}>
        <table className="w-full text-sm tabular-nums">
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left">{t('day')}</th>
              {HOURS.map((hour) => (
                <th key={hour} scope="col" className="px-2 py-1 text-right font-semibold">{hourText(hour)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WEEKDAYS.map((weekday) => (
              <tr key={weekday} className="border-t border-hairline">
                <th scope="row" className="px-2 py-1 text-left font-semibold">{day(weekday)}</th>
                {HOURS.map((hour) => {
                  const cell = cellAt(weekday, hour);
                  const pct = cell?.occupancy_pct ?? null;
                  return (
                    <td key={hour} className="px-2 py-1 text-right">
                      {pct === null ? (
                        <>
                          <span aria-hidden="true">—</span>
                          <span className="sr-only">{t('noData')}</span>
                        </>
                      ) : (
                        tr('percent', { n: number.format(pct) })
                      )}
                      <span className="block text-xs font-normal text-ink-muted">{t('samples', { count: cell?.samples ?? 0 })}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div>
      {/* Below sm the chart keeps a readable size and scrolls inside this region; the page itself never scrolls (A6). */}
      <div data-testid="heatmap-scroll" role="region" aria-label={t('chartRegion')} tabIndex={0} className={`overflow-x-auto rounded-sm outline-none ${ring}`}>
      <svg
        data-testid="heatmap-chart"
        role="img"
        aria-label={t('chartLabel')}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width="100%"
        className="block h-auto w-full min-w-[560px] text-ink sm:min-w-0"
      >
        {HOURS.map((hour) => (
          <text
            key={hour}
            data-hour-label={hour}
            x={LEFT + hour * CELL_W + CELL_W / 2}
            y={TOP - 5}
            textAnchor="middle"
            fontSize={9}
            className={`fill-ink-muted ${hour % 3 === 0 ? '' : 'hidden xl:block'}`}
          >
            {hour}
          </text>
        ))}
        {WEEKDAYS.map((weekday) => (
          <text key={weekday} x={LEFT - 5} y={TOP + (weekday - 1) * CELL_H + CELL_H / 2} textAnchor="end" dominantBaseline="central" fontSize={9} className="fill-ink-muted">
            {day(weekday)}
          </text>
        ))}
        {WEEKDAYS.flatMap((weekday) =>
          HOURS.map((hour) => {
            const cell = cellAt(weekday, hour);
            const pct = cell?.occupancy_pct ?? null;
            const bin = heatmapBin(pct);
            const x = LEFT + hour * CELL_W;
            const y = TOP + (weekday - 1) * CELL_H;
            const when = `${day(weekday)} ${hourText(hour)}`;
            const title =
              pct === null
                ? `${when} · ${t('noData')}`
                : `${when} · ${tr('percent', { n: number.format(pct) })} · ${t('samples', { count: cell?.samples ?? 0 })}`;
            return (
              <g key={`${weekday}:${hour}`} data-weekday={weekday} data-hour={hour} data-bin={bin ?? 'none'}>
                <title>{title}</title>
                <rect
                  x={x + 1}
                  y={y + 1}
                  width={CELL_W - 2}
                  height={CELL_H - 2}
                  rx={3}
                  className={bin === null ? 'fill-surface-sunken stroke-hairline' : undefined}
                  strokeWidth={bin === null ? 1 : undefined}
                  style={bin === null ? undefined : { fill: mix(bin) }}
                />
                {/* The number only fits when the chart is wide; the title and the table carry it below that. */}
                <text
                  x={x + CELL_W / 2}
                  y={y + CELL_H / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={8}
                  className={`hidden xl:block ${bin === null ? 'fill-ink-muted' : textClass(bin)}`}
                >
                  {pct === null ? '—' : Math.round(pct)}
                </text>
              </g>
            );
          }),
        )}
      </svg>
      </div>
      <ul aria-label={t('legend')} className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-ink">
        {BIN_RANGE.map(([from, to], bin) => (
          <li key={bin} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="size-4 shrink-0 rounded-sm" style={{ background: mix(bin as HeatmapBin) }} />
            {t('bin', { from, to })}
          </li>
        ))}
        <li className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="size-4 shrink-0 rounded-sm border border-hairline bg-surface-sunken" />
          {t('noData')}
        </li>
      </ul>
    </div>
  );
}
