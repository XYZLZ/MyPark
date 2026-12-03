import { z } from 'zod';

/**
 * Admin analytics of the M4 analytics slice: occupancy history, heatmap, peaks,
 * reservation metrics and the revenue summary. Responses are strict, like every
 * response schema. Each table also has a CSV twin, named by `ANALYTICS_TABLES`.
 */

export const ANALYTICS_TABLES = ['occupancy', 'heatmap', 'peaks', 'reservations', 'revenue'] as const;
export type AnalyticsTable = (typeof ANALYTICS_TABLES)[number];

/** The longest range, in inclusive lot-local days. A longer one is 422 `analytics.range_invalid` (`too_long`). */
export const ANALYTICS_MAX_DAYS = 366;

/** Bounds of the `n` query of the peaks endpoint. */
export const PEAKS_N = { min: 1, max: 20, default: 5 } as const;

/** Occupancy bucket sizes. Absent means the automatic resolution. */
export const ANALYTICS_BUCKETS = ['5m', '1h', '1d', '1w'] as const;
export type AnalyticsBucket = (typeof ANALYTICS_BUCKETS)[number];

/** The longest range, in days, an explicit bucket may cover. `1d` and `1w` have no limit. */
export const BUCKET_MAX_DAYS = { '5m': 7, '1h': 92 } as const;

/** ISO weekdays, Monday is 1. */
export const ISO_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** The stored `reservations.refund_reason` values, in contract order. */
export const REFUND_REASONS = [
  'cancelled_before_arrival',
  'none_after_arrival',
  'facility_unavailable',
  'facility_closed',
  'admin_override',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const RESERVATION_GROUPS = ['day', 'week', 'month'] as const;
export type ReservationGroup = (typeof RESERVATION_GROUPS)[number];

export const REVENUE_SOURCES = ['reservation', 'ticket', 'desk_ticket'] as const;
export type RevenueSource = (typeof REVENUE_SOURCES)[number];
export const REVENUE_METHODS = ['gateway_sim', 'cash'] as const;
export type RevenueMethod = (typeof REVENUE_METHODS)[number];
export const REVENUE_GROUPS = ['none', 'day', 'week', 'month'] as const;
export type RevenueGroup = (typeof REVENUE_GROUPS)[number];

/** The counts the peaks screen offers. The server accepts `PEAKS_N.min` to `PEAKS_N.max`. */
export const PEAKS_N_OPTIONS = [5, 10, 20] as const;

const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const countField = z.number().int().nonnegative();
const pctField = z.number().min(0).max(100);
const weekdayField = z.number().int().min(1).max(7);
const hourField = z.number().int().min(0).max(23);

const rangeShape = { from: dateField, to: dateField };

const occupancyBucketSchema = z.strictObject({
  bucket_start: z.string(),
  occupied_avg: z.number(),
  available_avg: z.number(),
  effective_capacity_avg: z.number(),
  occupancy_pct: pctField.nullable(),
  samples: z.number().int().positive(),
});

export const occupancyHistorySchema = z.strictObject({
  ...rangeShape,
  granularity: z.enum(ANALYTICS_BUCKETS),
  /** Ascending. A bucket with no snapshot is absent, so a client draws a break. */
  points: z.array(occupancyBucketSchema),
});

const heatmapCellSchema = z.strictObject({
  weekday: weekdayField,
  hour: hourField,
  occupancy_pct: pctField.nullable(),
  samples: countField,
});

export const heatmapSchema = z.strictObject({
  ...rangeShape,
  /** Always 168 cells: weekday 1..7, then hour 0..23. */
  cells: z.array(heatmapCellSchema).length(168),
});

const peakCellSchema = z.strictObject({
  rank: z.number().int().positive(),
  weekday: weekdayField,
  hour: hourField,
  occupancy_pct: pctField,
  samples: z.number().int().positive(),
});

export const peaksSchema = z.strictObject({
  ...rangeShape,
  n: z.number().int().min(PEAKS_N.min).max(PEAKS_N.max),
  cells: z.array(peakCellSchema).max(PEAKS_N.max),
  times_full: countField,
});

const reservationCountersShape = {
  created: countField,
  confirmed: countField,
  cancelled_with_refund: countField,
  cancelled_without_refund: countField,
  completed: countField,
  expired_no_show: countField,
  fee_revenue_cents: z.number().int(),
};

const reservationMetricsDaySchema = z.strictObject({ date: dateField, ...reservationCountersShape });

const reservationTotalsSchema = z.strictObject({
  ...reservationCountersShape,
  /** 0..1; null when no reservation completed or expired as a no-show. */
  no_show_rate: z.number().min(0).max(1).nullable(),
});

export const reservationMetricsSchema = z.strictObject({
  ...rangeShape,
  totals: reservationTotalsSchema,
  days: z.array(reservationMetricsDaySchema),
});

const revenueLineSchema = z
  .strictObject({
    kind: z.enum(['reservation_fee', 'parking_fee']),
    credential_kind: z.enum(['ticket', 'reservation']).nullable(),
    payments: countField,
    gross_cents: z.number().int(),
    refunds_cents: z.number().int(),
    /** Gross minus refunds. It can be negative. */
    net_cents: z.number().int(),
  })
  .refine((line) => (line.kind === 'reservation_fee') === (line.credential_kind === null), {
    error: 'credential_kind is null only on reservation_fee',
    path: ['credential_kind'],
  });

export const revenueSummarySchema = z.strictObject({
  ...rangeShape,
  /** Always three: reservation_fee, parking_fee/ticket, parking_fee/reservation. */
  lines: z.array(revenueLineSchema).length(3),
  total_net_cents: z.number().int(),
});

const periodDatesShape = { period_start: dateField, period_end: dateField };

const reservationPeriodCountersShape = {
  created: countField,
  confirmed: countField,
  pending_payment: countField,
  awaiting_arrival: countField,
  checked_in: countField,
  completed: countField,
  cancelled_with_refund: countField,
  cancelled_without_refund: countField,
  expired_unpaid: countField,
  expired_no_show: countField,
  fee_revenue_cents: z.number().int(),
};

const reservationPeriodSchema = z.strictObject({ ...periodDatesShape, ...reservationPeriodCountersShape });

const reservationPeriodTotalsSchema = z.strictObject({
  ...reservationPeriodCountersShape,
  /** 0..1; null when no reservation completed or expired as a no-show. */
  no_show_rate: z.number().min(0).max(1).nullable(),
});

/**
 * The grouped answer of the reservation report. Only a request with `group` gets it; without one the
 * answer stays `reservationMetricsSchema` (D1). The first and last period can be partial.
 */
export const reservationPeriodsSchema = z.strictObject({
  ...rangeShape,
  group: z.enum(RESERVATION_GROUPS),
  totals: reservationPeriodTotalsSchema,
  periods: z.array(reservationPeriodSchema),
});

const revenuePeriodSchema = z.strictObject({
  ...periodDatesShape,
  lines: z.array(revenueLineSchema).length(3),
  total_net_cents: z.number().int(),
});

/**
 * The grouped answer of the revenue report. Only `group` day, week or month gets it; `none` or absent stays
 * `revenueSummarySchema` (D1), so `group` here is never `none`.
 */
export const revenueReportSchema = z.strictObject({
  ...rangeShape,
  group: z.enum(['day', 'week', 'month']),
  lines: z.array(revenueLineSchema).length(3),
  total_net_cents: z.number().int(),
  periods: z.array(revenuePeriodSchema),
});

/** The `details` of a 422 `analytics.range_invalid`. */
export const analyticsRangeInvalidDetailsSchema = z.strictObject({
  reason: z.enum(['order', 'too_long', 'future', 'bucket_too_fine']),
});

export type OccupancyHistory = z.output<typeof occupancyHistorySchema>;
export type OccupancyBucket = z.output<typeof occupancyBucketSchema>;
export type Heatmap = z.output<typeof heatmapSchema>;
export type HeatmapCell = z.output<typeof heatmapCellSchema>;
export type Peaks = z.output<typeof peaksSchema>;
export type PeakCell = z.output<typeof peakCellSchema>;
export type ReservationMetrics = z.output<typeof reservationMetricsSchema>;
export type ReservationMetricsDay = z.output<typeof reservationMetricsDaySchema>;
export type ReservationTotals = z.output<typeof reservationTotalsSchema>;
export type RevenueSummary = z.output<typeof revenueSummarySchema>;
export type RevenueLine = z.output<typeof revenueLineSchema>;
export type ReservationPeriods = z.output<typeof reservationPeriodsSchema>;
export type ReservationPeriod = z.output<typeof reservationPeriodSchema>;
export type ReservationPeriodTotals = z.output<typeof reservationPeriodTotalsSchema>;
export type RevenueReport = z.output<typeof revenueReportSchema>;
export type RevenuePeriod = z.output<typeof revenuePeriodSchema>;
export type AnalyticsRangeInvalidDetails = z.output<typeof analyticsRangeInvalidDetailsSchema>;
