import { describe, expect, test } from 'vitest';
import { analyticsSearch, bucketAllowed, filtersFromSearchParams, writeItemFilters, DEFAULT_FILTERS } from './filters';
import type { ReportRange } from './range';

const R8W: ReportRange = { preset: '8w', from: '2026-10-02', to: '2026-11-26' };
const R7D: ReportRange = { preset: '7d', from: '2026-11-20', to: '2026-11-26' };
const read = (search: string, range = R8W) => filtersFromSearchParams(new URLSearchParams(search), range);

describe('filtersFromSearchParams', () => {
  test('no parameters give the defaults', () => {
    expect(read('')).toEqual(DEFAULT_FILTERS);
  });

  test('reads each prefix and falls back per value', () => {
    expect(read('occ_weekdays=1,9').occupancy.weekdays).toEqual([]);
    expect(read('occ_hour_from=18&occ_hour_to=8').occupancy).toMatchObject({ hourFrom: 0, hourTo: 24 });
    expect(read('pk_n=7').peaks.n).toBe(5);
    expect(read('res_group=week').reservations.group).toBe('week');
    expect(read('').reservations.group).toBe('day');
    expect(read('res_group=year').reservations.group).toBe('day');
    expect(read('rev_group=month').revenue.group).toBe('month');
    expect(read('hm_weekdays=7,1,1&hm_hour_from=6&hm_hour_to=9').heatmap).toEqual({ weekdays: [1, 7], hourFrom: 6, hourTo: 9 });
    expect(read('pk_n=20&pk_weekdays=2').peaks).toEqual({ n: 20, weekdays: [2] });
    expect(read('res_status=completed,cancelled&res_refund_reason=admin_override').reservations).toMatchObject({
      status: ['completed', 'cancelled'],
      refundReason: ['admin_override'],
    });
    expect(read('rev_source=desk_ticket&rev_method=cash').revenue).toMatchObject({ source: ['desk_ticket'], method: ['cash'] });
    expect(read('res_status=open').reservations.status).toEqual([]);
  });

  test('a bucket too fine for the range falls back to automatic', () => {
    expect(read('occ_bucket=5m', R8W).occupancy.bucket).toBeNull();
    expect(read('occ_bucket=5m', R7D).occupancy.bucket).toBe('5m');
    expect(read('occ_bucket=1h', R8W).occupancy.bucket).toBe('1h');
    expect(read('occ_bucket=2h', R7D).occupancy.bucket).toBeNull();
  });
});

describe('bucketAllowed', () => {
  test('uses the contract limits', () => {
    expect(bucketAllowed('5m', 7)).toBe(true);
    expect(bucketAllowed('5m', 8)).toBe(false);
    expect(bucketAllowed('1h', 92)).toBe(true);
    expect(bucketAllowed('1h', 93)).toBe(false);
    expect(bucketAllowed('1d', 366)).toBe(true);
    expect(bucketAllowed('1w', 366)).toBe(true);
  });
});

describe('analyticsSearch', () => {
  const range = { from: '2026-11-01', to: '2026-11-30' };

  test('normalizes like the server', () => {
    const occ = DEFAULT_FILTERS.occupancy;
    expect(analyticsSearch('occupancy', range, occ)).toBe('?from=2026-11-01&to=2026-11-30');
    expect(analyticsSearch('occupancy', range, { ...occ, weekdays: [3, 1, 3] })).toBe('?from=2026-11-01&to=2026-11-30&weekdays=1,3');
    expect(analyticsSearch('occupancy', range, { ...occ, weekdays: [1, 2, 3, 4, 5, 6, 7] })).toBe('?from=2026-11-01&to=2026-11-30');
    expect(analyticsSearch('occupancy', range, { ...occ, hourFrom: 0, hourTo: 24 })).toBe('?from=2026-11-01&to=2026-11-30');
    expect(analyticsSearch('occupancy', range, { bucket: '1w', weekdays: [7], hourFrom: 6, hourTo: 18 })).toBe(
      '?from=2026-11-01&to=2026-11-30&bucket=1w&weekdays=7&hour_from=6&hour_to=18',
    );
    const res = DEFAULT_FILTERS.reservations;
    expect(analyticsSearch('reservations', range, res)).toBe('?from=2026-11-01&to=2026-11-30&group=day');
    expect(
      analyticsSearch('reservations', range, {
        status: ['completed', 'pending_payment'],
        refundReason: ['facility_closed', 'cancelled_before_arrival'],
        group: 'month',
      }),
    ).toBe('?from=2026-11-01&to=2026-11-30&status=pending_payment,completed&refund_reason=cancelled_before_arrival,facility_closed&group=month');
    const rev = DEFAULT_FILTERS.revenue;
    expect(analyticsSearch('revenue', range, rev)).toBe('?from=2026-11-01&to=2026-11-30');
    expect(analyticsSearch('revenue', range, { source: ['reservation', 'ticket', 'desk_ticket'], method: ['gateway_sim', 'cash'], group: 'none' })).toBe(
      '?from=2026-11-01&to=2026-11-30',
    );
    expect(analyticsSearch('revenue', range, { source: ['desk_ticket'], method: ['cash'], group: 'week' })).toBe(
      '?from=2026-11-01&to=2026-11-30&source=desk_ticket&method=cash&group=week',
    );
    expect(analyticsSearch('heatmap', range, { weekdays: [6, 7], hourFrom: 8, hourTo: 24 })).toBe('?from=2026-11-01&to=2026-11-30&weekdays=6,7&hour_from=8');
    expect(analyticsSearch('peaks', range, { n: 10, weekdays: [] })).toBe('?from=2026-11-01&to=2026-11-30&n=10');
  });

  test('never emits an empty list parameter', () => {
    expect(analyticsSearch('reservations', range, { status: [], refundReason: [], group: 'day' })).not.toMatch(/status=&|refund_reason=&|=$/);
  });
});

describe('writeItemFilters', () => {
  test('keeps the range and the other items', () => {
    const params = new URLSearchParams('range=7d&hm_weekdays=1');
    const next = writeItemFilters(params, 'occupancy', { bucket: '1h', weekdays: [2, 5], hourFrom: 0, hourTo: 20 });
    expect(next.get('range')).toBe('7d');
    expect(next.get('hm_weekdays')).toBe('1');
    expect(next.get('occ_bucket')).toBe('1h');
    expect(next.get('occ_weekdays')).toBe('2,5');
    expect(next.get('occ_hour_from')).toBeNull();
    expect(next.get('occ_hour_to')).toBe('20');
    expect(params.get('occ_bucket')).toBeNull();
  });

  test('drops defaults and replaces the previous values of the item only', () => {
    const params = new URLSearchParams('occ_bucket=1h&occ_weekdays=1&res_group=week&pk_n=10');
    const next = writeItemFilters(params, 'occupancy', DEFAULT_FILTERS.occupancy);
    expect(next.toString()).toBe('res_group=week&pk_n=10');
    expect(writeItemFilters(next, 'reservations', DEFAULT_FILTERS.reservations).toString()).toBe('pk_n=10');
    expect(writeItemFilters(next, 'peaks', DEFAULT_FILTERS.peaks).toString()).toBe('res_group=week');
  });

  test('round-trips through filtersFromSearchParams', () => {
    const value = { source: ['reservation' as const], method: ['cash' as const], group: 'day' as const };
    const next = writeItemFilters(new URLSearchParams(), 'revenue', value);
    expect(filtersFromSearchParams(next, R8W).revenue).toEqual(value);
  });
});
