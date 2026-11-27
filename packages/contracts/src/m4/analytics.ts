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
  granularity: z.enum(['5m', '1h', '1d']),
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

/** The `details` of a 422 `analytics.range_invalid`. */
export const analyticsRangeInvalidDetailsSchema = z.strictObject({
  reason: z.enum(['order', 'too_long', 'future']),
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
export type AnalyticsRangeInvalidDetails = z.output<typeof analyticsRangeInvalidDetailsSchema>;
