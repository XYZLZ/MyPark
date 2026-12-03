import {
  ANALYTICS_BUCKETS,
  BUCKET_MAX_DAYS,
  ISO_WEEKDAYS,
  PEAKS_N_OPTIONS,
  REFUND_REASONS,
  RESERVATION_GROUPS,
  RESERVATION_STATUSES,
  REVENUE_GROUPS,
  REVENUE_METHODS,
  REVENUE_SOURCES,
  type AnalyticsBucket,
  type AnalyticsTable,
  type RefundReason,
  type ReservationGroup,
  type ReservationStatus,
  type RevenueGroup,
  type RevenueMethod,
  type RevenueSource,
} from '@mypark/contracts';
import type { ReportRange } from './range';

type PeaksN = (typeof PEAKS_N_OPTIONS)[number];

export type OccupancyFilters = { bucket: AnalyticsBucket | null; weekdays: number[]; hourFrom: number; hourTo: number };
export type HeatmapFilters = { weekdays: number[]; hourFrom: number; hourTo: number };
export type PeaksFilters = { n: PeaksN; weekdays: number[] };
export type ReservationFilters = { status: ReservationStatus[]; refundReason: RefundReason[]; group: ReservationGroup };
export type RevenueFilters = { source: RevenueSource[]; method: RevenueMethod[]; group: RevenueGroup };
export type ItemFilters = {
  occupancy: OccupancyFilters;
  heatmap: HeatmapFilters;
  peaks: PeaksFilters;
  reservations: ReservationFilters;
  revenue: RevenueFilters;
};

export const ITEM_PREFIX = { occupancy: 'occ_', heatmap: 'hm_', peaks: 'pk_', reservations: 'res_', revenue: 'rev_' } as const;

const FIRST_HOUR = 0;
const LAST_HOUR = 24;
const DEFAULT_N: PeaksN = 5;

export const DEFAULT_FILTERS: ItemFilters = {
  occupancy: { bucket: null, weekdays: [], hourFrom: FIRST_HOUR, hourTo: LAST_HOUR },
  heatmap: { weekdays: [], hourFrom: FIRST_HOUR, hourTo: LAST_HOUR },
  peaks: { n: DEFAULT_N, weekdays: [] },
  reservations: { status: [], refundReason: [], group: 'day' },
  revenue: { source: [], method: [], group: 'none' },
};

const DAY_MS = 86_400_000;

function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!) / DAY_MS;
}

/** Inclusive number of days of the range. */
export function rangeDays(range: { from: string; to: string }): number {
  return dayNumber(range.to) - dayNumber(range.from) + 1;
}

/** Whether the server accepts `bucket` for a range of `days` days (`bucket_too_fine` otherwise). */
export function bucketAllowed(bucket: AnalyticsBucket, days: number): boolean {
  const limit = (BUCKET_MAX_DAYS as Partial<Record<AnalyticsBucket, number>>)[bucket];
  return limit === undefined || days <= limit;
}

/** A comma list of known values, in contract order and without duplicates. Any unknown or empty item makes it `[]`. */
function readList<T extends string | number>(raw: string | null, allowed: readonly T[]): T[] {
  if (raw === null || raw === '') return [];
  const picked = new Set<T>();
  for (const part of raw.split(',')) {
    const item = allowed.find((value) => String(value) === part);
    if (item === undefined) return [];
    picked.add(item);
  }
  return allowed.filter((value) => picked.has(value));
}

function readOne<T extends string | number>(raw: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.find((value) => String(value) === raw) ?? fallback;
}

function readInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null || !/^\d{1,2}$/.test(raw)) return fallback;
  const value = Number(raw);
  return value >= min && value <= max ? value : fallback;
}

/** `from` 0..23 and `to` 1..24; an inverted or empty window falls back to the whole day. */
function readHours(params: URLSearchParams, prefix: string): { hourFrom: number; hourTo: number } {
  const hourFrom = readInt(params.get(`${prefix}hour_from`), 0, 23, FIRST_HOUR);
  const hourTo = readInt(params.get(`${prefix}hour_to`), 1, 24, LAST_HOUR);
  return hourFrom < hourTo ? { hourFrom, hourTo } : { hourFrom: FIRST_HOUR, hourTo: LAST_HOUR };
}

/** The per-item filters of the URL (D13). An invalid value falls back to its default, with no request. */
export function filtersFromSearchParams(params: URLSearchParams, range: ReportRange): ItemFilters {
  const bucket = ANALYTICS_BUCKETS.find((value) => value === params.get('occ_bucket')) ?? null;
  return {
    occupancy: {
      bucket: bucket !== null && bucketAllowed(bucket, rangeDays(range)) ? bucket : null,
      weekdays: readList(params.get('occ_weekdays'), ISO_WEEKDAYS),
      ...readHours(params, 'occ_'),
    },
    heatmap: { weekdays: readList(params.get('hm_weekdays'), ISO_WEEKDAYS), ...readHours(params, 'hm_') },
    peaks: { n: readOne(params.get('pk_n'), PEAKS_N_OPTIONS, DEFAULT_N), weekdays: readList(params.get('pk_weekdays'), ISO_WEEKDAYS) },
    reservations: {
      status: readList(params.get('res_status'), RESERVATION_STATUSES),
      refundReason: readList(params.get('res_refund_reason'), REFUND_REASONS),
      group: readOne(params.get('res_group'), RESERVATION_GROUPS, 'day'),
    },
    revenue: {
      source: readList(params.get('rev_source'), REVENUE_SOURCES),
      method: readList(params.get('rev_method'), REVENUE_METHODS),
      group: readOne(params.get('rev_group'), REVENUE_GROUPS, 'none'),
    },
  };
}

type Entries = [name: string, value: string][];

/** The URL parameters of one item, without the prefix. Defaults are left out. */
function itemEntries<T extends AnalyticsTable>(table: T, value: ItemFilters[T]): Entries {
  const out: Entries = [];
  const list = (name: string, items: readonly (string | number)[]) => {
    if (items.length > 0) out.push([name, items.join(',')]);
  };
  const hours = (v: { hourFrom: number; hourTo: number }) => {
    if (v.hourFrom !== FIRST_HOUR) out.push(['hour_from', String(v.hourFrom)]);
    if (v.hourTo !== LAST_HOUR) out.push(['hour_to', String(v.hourTo)]);
  };
  switch (table) {
    case 'occupancy': {
      const v = value as OccupancyFilters;
      if (v.bucket !== null) out.push(['bucket', v.bucket]);
      list('weekdays', sortedBy(v.weekdays, ISO_WEEKDAYS));
      hours(v);
      break;
    }
    case 'heatmap': {
      const v = value as HeatmapFilters;
      list('weekdays', sortedBy(v.weekdays, ISO_WEEKDAYS));
      hours(v);
      break;
    }
    case 'peaks': {
      const v = value as PeaksFilters;
      if (v.n !== DEFAULT_N) out.push(['n', String(v.n)]);
      list('weekdays', sortedBy(v.weekdays, ISO_WEEKDAYS));
      break;
    }
    case 'reservations': {
      const v = value as ReservationFilters;
      list('status', sortedBy(v.status, RESERVATION_STATUSES));
      list('refund_reason', sortedBy(v.refundReason, REFUND_REASONS));
      if (v.group !== 'day') out.push(['group', v.group]);
      break;
    }
    case 'revenue': {
      const v = value as RevenueFilters;
      list('source', sortedBy(v.source, REVENUE_SOURCES));
      list('method', sortedBy(v.method, REVENUE_METHODS));
      if (v.group !== 'none') out.push(['group', v.group]);
      break;
    }
  }
  return out;
}

/** Contract order, no duplicates, nothing outside the contract. */
function sortedBy<T extends string | number>(items: readonly T[], order: readonly T[]): T[] {
  return order.filter((value) => items.includes(value));
}

/** The URL with one item's filters replaced. The range and the other items are kept; defaults are not written. */
export function writeItemFilters<T extends AnalyticsTable>(params: URLSearchParams, table: T, value: ItemFilters[T]): URLSearchParams {
  const prefix = ITEM_PREFIX[table];
  const next = new URLSearchParams();
  for (const [name, v] of params) {
    if (!name.startsWith(prefix)) next.append(name, v);
  }
  for (const [name, v] of itemEntries(table, value)) next.set(`${prefix}${name}`, v);
  return next;
}

/** A list that narrows the rows: empty, or the whole contract set, is "no filter" (D2). */
function narrowing(items: readonly (string | number)[], all: readonly (string | number)[]): string | null {
  return items.length === 0 || items.length >= all.length ? null : items.join(',');
}

/**
 * The query of one analytics table, in API names (D14). It is the only builder: the view and the CSV
 * both use it, so a download always carries the view's filters. Lists are one comma-separated value,
 * sorted and without duplicates; a full set, `hour_from=0` and `hour_to=24` are left out (D2).
 */
export function analyticsSearch<T extends AnalyticsTable>(table: T, range: { from: string; to: string }, filters: ItemFilters[T]): string {
  const out: Entries = [
    ['from', range.from],
    ['to', range.to],
  ];
  const push = (name: string, value: string | null) => {
    if (value !== null) out.push([name, value]);
  };
  const hours = (v: { hourFrom: number; hourTo: number }) => {
    if (v.hourFrom !== FIRST_HOUR) push('hour_from', String(v.hourFrom));
    if (v.hourTo !== LAST_HOUR) push('hour_to', String(v.hourTo));
  };
  const weekdays = (items: readonly number[]) => push('weekdays', narrowing(sortedBy(items, ISO_WEEKDAYS), ISO_WEEKDAYS));
  switch (table) {
    case 'occupancy': {
      const v = filters as OccupancyFilters;
      push('bucket', v.bucket);
      weekdays(v.weekdays);
      hours(v);
      break;
    }
    case 'heatmap': {
      const v = filters as HeatmapFilters;
      weekdays(v.weekdays);
      hours(v);
      break;
    }
    case 'peaks': {
      const v = filters as PeaksFilters;
      push('n', String(v.n));
      weekdays(v.weekdays);
      break;
    }
    case 'reservations': {
      const v = filters as ReservationFilters;
      push('status', narrowing(sortedBy(v.status, RESERVATION_STATUSES), RESERVATION_STATUSES));
      // The full set of reasons still drops reservations without one, so it never normalizes away.
      const reasons = sortedBy(v.refundReason, REFUND_REASONS);
      push('refund_reason', reasons.length === 0 ? null : reasons.join(','));
      // Always sent: the grouped answer is the one the screen renders (D13).
      push('group', v.group);
      break;
    }
    case 'revenue': {
      const v = filters as RevenueFilters;
      push('source', narrowing(sortedBy(v.source, REVENUE_SOURCES), REVENUE_SOURCES));
      push('method', narrowing(sortedBy(v.method, REVENUE_METHODS), REVENUE_METHODS));
      if (v.group !== 'none') push('group', v.group);
      break;
    }
  }
  // Values are safe ASCII from the contract, so the comma stays literal.
  return `?${out.map(([name, value]) => `${name}=${value}`).join('&')}`;
}
