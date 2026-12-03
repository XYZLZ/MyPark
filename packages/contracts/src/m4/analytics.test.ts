import { expect, test } from 'vitest';
import {
  analyticsRangeInvalidErrorFixture,
  heatmapFixture,
  occupancyHistoryFixture,
  occupancyWeeklyFixture,
  peaksFixture,
  reservationMetricsFixture,
  reservationPeriodsFixture,
  revenueReportFixture,
  revenueSummaryFixture,
} from '../fixtures/m4';
import {
  ANALYTICS_MAX_DAYS,
  ANALYTICS_BUCKETS,
  ANALYTICS_TABLES,
  BUCKET_MAX_DAYS,
  ISO_WEEKDAYS,
  PEAKS_N,
  PEAKS_N_OPTIONS,
  REFUND_REASONS,
  RESERVATION_GROUPS,
  REVENUE_GROUPS,
  REVENUE_METHODS,
  REVENUE_SOURCES,
  analyticsRangeInvalidDetailsSchema,
  heatmapSchema,
  occupancyHistorySchema,
  peaksSchema,
  reservationMetricsSchema,
  reservationPeriodsSchema,
  revenueReportSchema,
  revenueSummarySchema,
} from './analytics';

test('every m4 analytics fixture parses with its schema', () => {
  expect(occupancyHistorySchema.safeParse(occupancyHistoryFixture).success).toBe(true);
  expect(heatmapSchema.safeParse(heatmapFixture).success).toBe(true);
  expect(peaksSchema.safeParse(peaksFixture).success).toBe(true);
  expect(reservationMetricsSchema.safeParse(reservationMetricsFixture).success).toBe(true);
  expect(revenueSummarySchema.safeParse(revenueSummaryFixture).success).toBe(true);
  expect(analyticsRangeInvalidDetailsSchema.safeParse(analyticsRangeInvalidErrorFixture.error.details).success).toBe(true);
  expect(analyticsRangeInvalidErrorFixture.error.code).toBe('analytics.range_invalid');
});

test('fixture shapes', () => {
  expect(occupancyHistoryFixture.granularity).toBe('1h');
  expect(occupancyHistoryFixture.points).toHaveLength(4);
  expect(peaksFixture.n).toBe(5);
  expect(peaksFixture.times_full).toBe(9);
  expect(reservationMetricsFixture.days).toHaveLength(2);
  expect(revenueSummaryFixture.lines[0]).toMatchObject({ kind: 'reservation_fee', net_cents: -15000 });
  expect(heatmapFixture.cells.filter((c) => c.occupancy_pct === null)).toEqual([{ weekday: 7, hour: 3, occupancy_pct: null, samples: 0 }]);
});

test('constants', () => {
  expect(ANALYTICS_TABLES).toEqual(['occupancy', 'heatmap', 'peaks', 'reservations', 'revenue']);
  expect(ANALYTICS_MAX_DAYS).toBe(366);
  expect(PEAKS_N).toEqual({ min: 1, max: 20, default: 5 });
});

test('heatmapSchema requires exactly 168 cells; weekday 0 and hour 24 are issues', () => {
  expect(heatmapSchema.safeParse({ ...heatmapFixture, cells: heatmapFixture.cells.slice(1) }).success).toBe(false);
  expect(heatmapSchema.safeParse({ ...heatmapFixture, cells: [...heatmapFixture.cells, heatmapFixture.cells[0]] }).success).toBe(false);
  const bad = (patch: object) => heatmapSchema.safeParse({ ...heatmapFixture, cells: [{ ...heatmapFixture.cells[0], ...patch }, ...heatmapFixture.cells.slice(1)] });
  expect(bad({ weekday: 0 }).success).toBe(false);
  expect(bad({ weekday: 8 }).success).toBe(false);
  expect(bad({ hour: 24 }).success).toBe(false);
});

test('revenueSummarySchema accepts a negative net; credential_kind null only on reservation_fee', () => {
  expect(revenueSummarySchema.safeParse(revenueSummaryFixture).success).toBe(true);
  const [fee, ticket, reservation] = revenueSummaryFixture.lines;
  const parking = { ...ticket, credential_kind: null };
  expect(revenueSummarySchema.safeParse({ ...revenueSummaryFixture, lines: [fee, parking, reservation] }).success).toBe(false);
  expect(revenueSummarySchema.safeParse({ ...revenueSummaryFixture, lines: [{ ...fee, credential_kind: 'ticket' }, ticket, reservation] }).success).toBe(false);
  expect(revenueSummarySchema.safeParse({ ...revenueSummaryFixture, lines: [fee, ticket] }).success).toBe(false);
});

test('peaksSchema needs a non-null occupancy_pct on every cell', () => {
  const cell = { ...peaksFixture.cells[0], occupancy_pct: null };
  expect(peaksSchema.safeParse({ ...peaksFixture, cells: [cell] }).success).toBe(false);
});

test('response schemas are strict', () => {
  expect(occupancyHistorySchema.safeParse({ ...occupancyHistoryFixture, extra: 1 }).success).toBe(false);
});

test('analyticsRangeInvalidDetailsSchema rejects an unknown reason', () => {
  expect(analyticsRangeInvalidDetailsSchema.safeParse({ reason: 'other' }).success).toBe(false);
  for (const reason of ['order', 'too_long', 'future']) expect(analyticsRangeInvalidDetailsSchema.safeParse({ reason }).success, reason).toBe(true);
});

test('the M4 fixtures still parse with the unchanged default schemas', () => {
  expect(occupancyHistorySchema.safeParse(occupancyHistoryFixture).success).toBe(true);
  expect(heatmapSchema.safeParse(heatmapFixture).success).toBe(true);
  expect(peaksSchema.safeParse(peaksFixture).success).toBe(true);
  expect(reservationMetricsSchema.safeParse(reservationMetricsFixture).success).toBe(true);
  expect(revenueSummarySchema.safeParse(revenueSummaryFixture).success).toBe(true);
  // D1: the legacy schemas know nothing of the grouped shapes.
  expect(reservationMetricsSchema.safeParse({ ...reservationMetricsFixture, periods: [] }).success).toBe(false);
  expect(
    reservationMetricsSchema.safeParse({
      ...reservationMetricsFixture,
      totals: { ...reservationMetricsFixture.totals, pending_payment: 0 },
    }).success,
  ).toBe(false);
  expect(revenueSummarySchema.safeParse({ ...revenueSummaryFixture, group: 'day', periods: [] }).success).toBe(false);
});

test('the grouped fixtures parse', () => {
  expect(reservationPeriodsSchema.safeParse(reservationPeriodsFixture).success).toBe(true);
  expect(revenueReportSchema.safeParse(revenueReportFixture).success).toBe(true);
  expect(occupancyHistorySchema.safeParse(occupancyWeeklyFixture).success).toBe(true);
  expect(reservationPeriodsFixture.group).toBe('week');
  expect(reservationPeriodsFixture.periods).toHaveLength(2);
  expect(reservationPeriodsFixture.periods[0]?.period_start).toBe(reservationPeriodsFixture.from);
  expect(revenueReportFixture.group).toBe('day');
  expect(revenueReportFixture.periods).toHaveLength(2);
  expect(occupancyWeeklyFixture.granularity).toBe('1w');
  expect(occupancyWeeklyFixture.points).toHaveLength(2);
});

test('reservationPeriodsSchema requires every D8 counter and period dates', () => {
  const [first, ...rest] = reservationPeriodsFixture.periods;
  const without = (key: string) => {
    const copy: Record<string, unknown> = { ...first };
    delete copy[key];
    return reservationPeriodsSchema.safeParse({ ...reservationPeriodsFixture, periods: [copy, ...rest] });
  };
  expect(without('awaiting_arrival').success).toBe(false);
  expect(without('period_end').success).toBe(false);
  expect(without('period_start').success).toBe(false);
  expect(reservationPeriodsSchema.safeParse({ ...reservationPeriodsFixture, group: 'none' }).success).toBe(false);
  const { awaiting_arrival: _a, ...totals } = reservationPeriodsFixture.totals;
  expect(reservationPeriodsSchema.safeParse({ ...reservationPeriodsFixture, totals }).success).toBe(false);
});

test('revenueReportSchema keeps three lines per period', () => {
  const [period, ...rest] = revenueReportFixture.periods;
  if (!period) throw new Error('fixture has periods');
  const four = { ...period, lines: [...period.lines, period.lines[1]] };
  expect(revenueReportSchema.safeParse({ ...revenueReportFixture, periods: [four, ...rest] }).success).toBe(false);
  expect(revenueReportSchema.safeParse({ ...revenueReportFixture, group: 'none' }).success).toBe(false);
});

test('bucket_too_fine is a range_invalid reason', () => {
  expect(analyticsRangeInvalidDetailsSchema.safeParse({ reason: 'bucket_too_fine' }).success).toBe(true);
});

test('filter constants', () => {
  expect(ANALYTICS_BUCKETS).toEqual(['5m', '1h', '1d', '1w']);
  expect(BUCKET_MAX_DAYS).toEqual({ '5m': 7, '1h': 92 });
  expect(ISO_WEEKDAYS).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(REFUND_REASONS).toEqual([
    'cancelled_before_arrival',
    'none_after_arrival',
    'facility_unavailable',
    'facility_closed',
    'admin_override',
  ]);
  expect(RESERVATION_GROUPS).toEqual(['day', 'week', 'month']);
  expect(REVENUE_SOURCES).toEqual(['reservation', 'ticket', 'desk_ticket']);
  expect(REVENUE_METHODS).toEqual(['gateway_sim', 'cash']);
  expect(REVENUE_GROUPS).toEqual(['none', 'day', 'week', 'month']);
  expect(PEAKS_N_OPTIONS).toEqual([5, 10, 20]);
});
