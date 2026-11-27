import type { AnalyticsRangeQuery } from '../api';

export type ReportPreset = 'today' | '7d' | '8w' | 'custom';
export type ReportRange = AnalyticsRangeQuery & { preset: ReportPreset };
export type RangeProblem = 'order' | 'too_long' | 'future';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const PRESET_BACK = { today: 0, '7d': 6, '8w': 55 } as const;

function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!) / DAY_MS;
}

function addDays(day: string, delta: number): string {
  return new Date((dayNumber(day) + delta) * DAY_MS).toISOString().slice(0, 10);
}

/** Today's date in the lot (America/Santo_Domingo, no daylight saving time), as `YYYY-MM-DD`. */
export function lotToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santo_Domingo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function presetRange(preset: Exclude<ReportPreset, 'custom'>, today: string): ReportRange {
  return { preset, from: addDays(today, -PRESET_BACK[preset]), to: today };
}

/** Same order as the server's `ParseRange`: order, then too_long, then future. Callers check the date pattern first. */
export function validateCustom(from: string, to: string, today: string): RangeProblem | null {
  if (from > to) return 'order';
  if (dayNumber(to) - dayNumber(from) + 1 > MAX_DAYS) return 'too_long';
  if (to > today) return 'future';
  return null;
}

export function isDay(value: string): boolean {
  return DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** `?range=today|7d|8w` or `?from=&to=`. Anything the API would refuse falls back to the 8-week default. */
export function rangeFromSearchParams(params: URLSearchParams, today: string): ReportRange {
  const preset = params.get('range');
  if (preset === 'today' || preset === '7d' || preset === '8w') return presetRange(preset, today);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  if (isDay(from) && isDay(to) && validateCustom(from, to, today) === null) return { preset: 'custom', from, to };
  return presetRange('8w', today);
}

/** The query string that `rangeFromSearchParams` reads back. */
export function rangeToSearch(range: ReportRange): string {
  return range.preset === 'custom' ? `from=${range.from}&to=${range.to}` : `range=${range.preset}`;
}
