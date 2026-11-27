import { expect, test } from 'vitest';
import {
  analyticsRangeInvalidErrorFixture,
  heatmapFixture,
  occupancyHistoryFixture,
  peaksFixture,
  reservationMetricsFixture,
  revenueSummaryFixture,
} from '../fixtures/m4';
import {
  ANALYTICS_MAX_DAYS,
  ANALYTICS_TABLES,
  PEAKS_N,
  analyticsRangeInvalidDetailsSchema,
  heatmapSchema,
  occupancyHistorySchema,
  peaksSchema,
  reservationMetricsSchema,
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
