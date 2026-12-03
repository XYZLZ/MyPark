import type { components } from '../openapi';
import { availabilityReducedFixture } from './m2';
import { adminLayoutOf } from './layout';

type Schemas = components['schemas'];

/** Typed M4 ops fixtures for client tests. Each `satisfies` its schema, so the contract cannot drift (no zod). */

const LOT_ID = '3f2b8c1e-6a4d-4e5f-9b7a-1c2d3e4f5a6b';
const RESERVATION_ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';
const PAYMENT_ID = '0191a2b3-d6e7-7f80-9a1b-2c3d4e5f6a7b';
const REFUND_ID = '0191a2b3-e8f9-7a0b-8c1d-3e4f5a6b7c8d';
const STAY_ID = '0191a2b3-f0a1-7b2c-9d3e-4f5a6b7c8d9e';
const CLOSURE_ID = '0191a2b3-a1b2-7c3d-8e4f-5a6b7c8d9e0f';

const driver = {
  id: '0191a2b3-0000-7000-8000-0000000000d1',
  email: 'maria.perez@example.com',
  first_name: 'María',
  last_name: 'Pérez',
} satisfies Schemas['AdminDriver'];

export const adminReservationFixture = {
  id: RESERVATION_ID,
  status: 'confirmed',
  arrival_at: '2026-12-01T15:00:00Z',
  window_start: '2026-12-01T14:45:00Z',
  window_end: '2026-12-01T15:20:00Z',
  fee_cents: 15000,
  created_at: '2026-11-30T13:00:00Z',
  plate_display: 'A123456',
  driver,
  cancelled_by: null,
  refund_reason: null,
  checked_in_at: null,
  stay_id: null,
} satisfies Schemas['AdminReservation'];

const payment = {
  id: PAYMENT_ID,
  receipt_no: 'MP-00000123',
  kind: 'reservation_fee',
  method: 'gateway_sim',
  amount_cents: 15000,
  status: 'succeeded',
  card_brand: 'visa',
  card_last4: '4242',
  failure_code: null,
  created_at: '2026-11-30T13:01:00Z',
  succeeded_at: '2026-11-30T13:02:00Z',
} satisfies Schemas['AdminPayment'];

const refund = {
  id: REFUND_ID,
  status: 'pending',
  amount_cents: 15000,
  reason: 'admin_override',
  created_at: '2026-11-30T20:00:00Z',
  succeeded_at: null,
} satisfies Schemas['AdminRefund'];

export const adminReservationDetailFixture = {
  ...adminReservationFixture,
  status: 'cancelled',
  cancelled_by: 'admin',
  refund_reason: 'admin_override',
  space: { code: 'E121', kind: 'standard', level: { code: 'N2', name: 'Nivel 2' }, block: { code: 'B', name: 'Bloque B' } },
  accessible: false,
  space_history: [{ at: '2026-11-30T14:00:00Z', from: 'E117', to: 'E121', reason: 'occupied' }],
  arrival_exception: null,
  reopenable_until: null,
  payments: [payment],
  refunds: [refund],
  timeline: [
    { at: '2026-11-30T13:00:00Z', kind: 'created', actor: 'driver' },
    { at: '2026-11-30T13:01:00Z', kind: 'payment_attempt', actor: 'driver' },
    { at: '2026-11-30T13:02:00Z', kind: 'payment_succeeded', actor: 'system' },
    { at: '2026-11-30T13:02:00Z', kind: 'confirmed', actor: 'system' },
    { at: '2026-11-30T20:00:00Z', kind: 'cancelled', actor: 'admin' },
    { at: '2026-11-30T20:00:00Z', kind: 'refund_queued', actor: 'admin' },
  ],
} satisfies Schemas['AdminReservationDetail'];

export const adminStayFixture = {
  id: STAY_ID,
  status: 'active',
  credential_kind: 'ticket',
  accepted_at: '2026-12-01T15:01:00Z',
  entered_at: '2026-12-01T15:02:00Z',
  paid_at: null,
  exit_deadline_at: null,
  exited_at: null,
  voided_at: null,
  lost_ticket: false,
  closed_by_admin: false,
  reservation_id: null,
  plate_display: null,
  employee_card_id: null,
} satisfies Schemas['AdminStay'];

export const adminStayDetailFixture = {
  ...adminStayFixture,
  amount_due_cents: 5000,
  payments: [],
  employee_code: null,
} satisfies Schemas['AdminStayDetail'];

export const lotClosureFixture = {
  id: CLOSURE_ID,
  starts_at: '2026-12-05T10:00:00Z',
  ends_at: '2026-12-05T18:00:00Z',
  reason: 'Mantenimiento del pavimento',
  state: 'upcoming',
  created_at: '2026-11-30T12:00:00Z',
  cancelled_at: null,
} satisfies Schemas['LotClosure'];

export const adminLotFixture = {
  id: LOT_ID,
  name: 'Parqueo Banreservas Zona Colonial',
  address: 'Calle Arzobispo Meriño No. 386, Zona Colonial, Santo Domingo',
  latitude: 18.473,
  longitude: -69.884,
  timezone: 'America/Santo_Domingo',
  capacity: 280,
  status: 'open',
  opening_hours: { always_open: true },
  active_closure: null,
  next_closure: lotClosureFixture,
} satisfies Schemas['AdminLot'];

/** 280 spaces `E001`..`E280`: 1..66 occupied, 278..280 out of service (the M2 `spacesFixture` layout). */
export const adminSpacesFixture: Schemas['AdminSpace'][] = Array.from({ length: 280 }, (_, i) => {
  const n = i + 1;
  const code = `E${String(n).padStart(3, '0')}`;
  const kind: Schemas['AdminSpace']['kind'] = n % 40 === 1 ? 'accessible' : 'standard';
  const layout = adminLayoutOf(code);
  if (n >= 278) return { code, kind, status: 'out_of_service', sensor_state: null, sensor_updated_at: null, ...layout, retired_at: null };
  const occupied = n <= 66;
  return {
    code,
    kind,
    status: occupied ? 'occupied' : 'free',
    sensor_state: occupied ? 'occupied' : 'free',
    sensor_updated_at: '2026-11-15T14:47:00Z',
    ...layout,
    retired_at: null,
  };
});

export const adminDashboardFixture = {
  lot: adminLotFixture,
  availability: availabilityReducedFixture,
  active_reservations: 4,
  recent_reservations: [adminReservationFixture],
  history_today: [
    { at: '2026-11-15T12:00:00Z', occupied: 40, available: 237, effective_capacity: 277 },
    { at: '2026-11-15T12:05:00Z', occupied: 52, available: 225, effective_capacity: 277 },
    { at: '2026-11-15T12:10:00Z', occupied: 66, available: 211, effective_capacity: 277 },
  ],
  system: {
    api: 'ok',
    worker: { status: 'ok', last_seen_at: '2026-11-15T14:46:50Z' },
    simulator: { status: 'unknown', last_seen_at: null },
    event_latency_p50_ms: 120,
    as_of: '2026-11-15T14:47:00Z',
  },
  open_alerts: 1,
} satisfies Schemas['AdminDashboard'];

// M4 config slice: tariff and policy versions, devices, employee cards and users.

const adminDriver = driver;
const ADMIN_ID = '0191a2b3-0000-7000-8000-0000000000a1';
const admin = { ...adminDriver, id: ADMIN_ID, email: 'admin@mypark.test', first_name: 'Rosa', last_name: 'Castillo' } satisfies Schemas['AdminDriver'];

const tariffValues = {
  first_hour_cents: 5000,
  additional_hour_cents: 2500,
  daily_cap_cents: 40000,
  lost_ticket_cents: 50000,
  reservation_fee_cents: 15000,
  exit_grace_minutes: 10,
  post_payment_exit_minutes: 15,
} satisfies Schemas['TariffValues'];

/** Newest saved first: the current version, one scheduled for later, and the one it replaced. */
export const tariffVersionsFixture = [
  { ...tariffValues, id: 3, effective_from: '2026-11-20T14:00:00Z', created_at: '2026-11-20T13:58:00Z', created_by: admin, state: 'current' },
  { ...tariffValues, id: 4, first_hour_cents: 6000, daily_cap_cents: 45000, effective_from: '2026-12-01T04:00:00Z', created_at: '2026-11-24T16:30:00Z', created_by: admin, state: 'scheduled' },
  { ...tariffValues, id: 1, first_hour_cents: 4500, effective_from: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', created_by: null, state: 'past' },
] satisfies Schemas['TariffVersion'][];

const policyValues = {
  max_reservable_pct: 30,
  booking_horizon_days: 7,
  arrival_grace_min: 20,
  early_arrival_min: 15,
  payment_timeout_min: 10,
  max_active_per_user: 1,
  slot_min: 5,
  noshow_block_threshold: 3,
  noshow_window_days: 30,
  noshow_block_days: 7,
} satisfies Schemas['PolicyValues'];

export const policyVersionsFixture = [
  { ...policyValues, id: 2, max_reservable_pct: 40, effective_from: '2026-11-22T14:00:00Z', created_at: '2026-11-22T13:55:00Z', created_by: admin, state: 'current' },
  { ...policyValues, id: 3, max_reservable_pct: 50, effective_from: '2026-12-10T04:00:00Z', created_at: '2026-11-24T16:40:00Z', created_by: admin, state: 'scheduled' },
  { ...policyValues, id: 1, effective_from: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', created_by: null, state: 'past' },
] satisfies Schemas['PolicyVersion'][];

const fleetDevice = (n: number, kind: Schemas['DeviceKind'], name: string) =>
  ({
    id: `019a6d00-0000-7000-8000-00000000000${n}`,
    kind,
    name,
    status: 'active',
    fleet: true,
    last_seen_at: '2026-11-25T14:46:50Z',
    created_at: '2026-11-15T12:00:00Z',
    revoked_at: null,
  }) satisfies Schemas['AdminDevice'];

const realDevice = {
  id: '0191a2b3-1111-7000-8000-0000000000d7',
  kind: 'pay_station',
  name: 'paystation-lobby',
  status: 'active',
  fleet: false,
  last_seen_at: null,
  created_at: '2026-11-24T15:00:00Z',
  revoked_at: null,
} satisfies Schemas['AdminDevice'];

/** The six simulator fleet devices plus one real device registered by an admin. */
export const adminDevicesFixture = [
  fleetDevice(1, 'podium', 'podium-entry-1'),
  fleetDevice(2, 'dispenser', 'dispenser-entry-1'),
  fleetDevice(3, 'entry_barrier', 'barrier-entry-1'),
  fleetDevice(4, 'exit_barrier', 'barrier-exit-1'),
  fleetDevice(5, 'pay_station', 'paystation-1'),
  fleetDevice(6, 'sensor_gateway', 'sensors-1'),
  realDevice,
] satisfies Schemas['AdminDevice'][];

/** A fake value: 43 base64url characters, like a real secret and nothing else. */
export const deviceSecretResultFixture = {
  device: realDevice,
  secret: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCde',
} satisfies Schemas['DeviceSecretResult'];

export const employeeCardsFixture = [
  {
    id: '0191a2b3-2222-7000-8000-0000000000c1',
    holder_name: 'Juan Pérez',
    employee_code: 'E-104',
    status: 'active',
    created_at: '2026-11-10T12:00:00Z',
    revoked_at: null,
    open_stay_id: STAY_ID,
  },
  {
    id: '0191a2b3-2222-7000-8000-0000000000c2',
    holder_name: 'Carmen Díaz',
    employee_code: 'E-117',
    status: 'active',
    created_at: '2026-11-10T12:05:00Z',
    revoked_at: null,
    open_stay_id: null,
  },
  {
    id: '0191a2b3-2222-7000-8000-0000000000c3',
    holder_name: 'Luis Mejía',
    employee_code: 'E-090',
    status: 'revoked',
    created_at: '2026-10-01T12:00:00Z',
    revoked_at: '2026-11-18T09:30:00Z',
    open_stay_id: null,
  },
] satisfies Schemas['EmployeeCard'][];

const activeDriver = {
  id: driver.id,
  email: driver.email,
  first_name: driver.first_name,
  last_name: driver.last_name,
  role: 'driver',
  status: 'active',
  created_at: '2026-10-05T12:00:00Z',
} satisfies Schemas['AdminUserSummary'];

export const adminUsersFixture = [
  activeDriver,
  { id: '0191a2b3-0000-7000-8000-0000000000d2', email: 'pedro.lora@example.com', first_name: 'Pedro', last_name: 'Lora', role: 'driver', status: 'suspended', created_at: '2026-10-07T12:00:00Z' },
  { id: '0191a2b3-0000-7000-8000-0000000000d3', email: null, first_name: 'Deleted', last_name: 'User', role: 'driver', status: 'deleted', created_at: '2026-10-09T12:00:00Z' },
] satisfies Schemas['AdminUserSummary'][];

export const adminUserDetailFixture = {
  ...activeDriver,
  phone: '+18095551234',
  locale: 'es-DO',
  email_verified_at: '2026-10-05T12:05:00Z',
  reservation_blocked_until: null,
  vehicles: [{ id: '0191a2b3-3333-7000-8000-0000000000e1', plate_display: 'A123456', make: 'Toyota', model: 'Corolla', color: 'Blanco' }],
  reservations: [adminReservationFixture],
  active_reservation_id: adminReservationFixture.id,
} satisfies Schemas['AdminUserDetail'];

/** The 409 answer of `DELETE /v1/me` while a booking and a refund are in flight. */
export const deletionBlockedErrorFixture = {
  error: {
    code: 'account.deletion_blocked',
    message: 'account deletion blocked',
    details: { reasons: ['active_reservation', 'pending_refund'] } satisfies Schemas['DeletionBlockedDetails'],
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];

// Analytics (slice 3). The range is 8 weeks, ending on the day before the fixture "now".

const ANALYTICS_RANGE = { from: '2026-09-28', to: '2026-11-22' };

export const occupancyHistoryFixture = {
  ...ANALYTICS_RANGE,
  granularity: '1h',
  // No bucket at 10:00 (a worker outage): the 2nd and 3rd points are not consecutive hours.
  points: [
    { bucket_start: '2026-11-22T08:00:00-04:00', occupied_avg: 38.5, available_avg: 61.5, effective_capacity_avg: 100, occupancy_pct: 38.5, samples: 12 },
    { bucket_start: '2026-11-22T09:00:00-04:00', occupied_avg: 62, available_avg: 38, effective_capacity_avg: 100, occupancy_pct: 62, samples: 12 },
    { bucket_start: '2026-11-22T11:00:00-04:00', occupied_avg: 91.3, available_avg: 8.7, effective_capacity_avg: 100, occupancy_pct: 91.3, samples: 12 },
    { bucket_start: '2026-11-22T12:00:00-04:00', occupied_avg: 88.9, available_avg: 11.1, effective_capacity_avg: 100, occupancy_pct: 88.9, samples: 11 },
  ],
} satisfies Schemas['OccupancyHistory'];

function heatmapCell(weekday: number, hour: number): Schemas['HeatmapCell'] {
  if (weekday === 7 && hour === 3) return { weekday, hour, occupancy_pct: null, samples: 0 };
  const weekend = weekday >= 6;
  const peak = hour >= 10 && hour <= 14;
  const pct = weekend ? (peak ? 42 : 36) : peak ? 85 + ((weekday + hour) % 8) : hour >= 7 && hour <= 20 ? 55 : 15;
  return { weekday, hour, occupancy_pct: pct, samples: 96 };
}

export const heatmapFixture = {
  ...ANALYTICS_RANGE,
  cells: Array.from({ length: 168 }, (_, i) => heatmapCell(Math.floor(i / 24) + 1, i % 24)),
} satisfies Schemas['Heatmap'];

export const peaksFixture = {
  ...ANALYTICS_RANGE,
  n: 5,
  cells: [
    { rank: 1, weekday: 3, hour: 11, occupancy_pct: 92, samples: 96 },
    { rank: 2, weekday: 2, hour: 12, occupancy_pct: 91, samples: 96 },
    { rank: 3, weekday: 4, hour: 10, occupancy_pct: 90, samples: 96 },
    { rank: 4, weekday: 1, hour: 13, occupancy_pct: 89, samples: 96 },
    { rank: 5, weekday: 5, hour: 11, occupancy_pct: 88, samples: 96 },
  ],
  times_full: 9,
} satisfies Schemas['Peaks'];

export const reservationMetricsFixture = {
  ...ANALYTICS_RANGE,
  totals: {
    created: 30,
    confirmed: 24,
    cancelled_with_refund: 3,
    cancelled_without_refund: 1,
    completed: 18,
    expired_no_show: 2,
    fee_revenue_cents: 270000,
    no_show_rate: 0.1,
  },
  days: [
    { date: '2026-11-21', created: 12, confirmed: 10, cancelled_with_refund: 1, cancelled_without_refund: 0, completed: 8, expired_no_show: 1, fee_revenue_cents: 120000 },
    { date: '2026-11-22', created: 18, confirmed: 14, cancelled_with_refund: 2, cancelled_without_refund: 1, completed: 10, expired_no_show: 1, fee_revenue_cents: 150000 },
  ],
} satisfies Schemas['ReservationMetrics'];

export const revenueSummaryFixture = {
  ...ANALYTICS_RANGE,
  lines: [
    // A refund for a charge made before the range makes the net negative: -15000 cents is RD$-150.00.
    { kind: 'reservation_fee', credential_kind: null, payments: 0, gross_cents: 0, refunds_cents: 15000, net_cents: -15000 },
    { kind: 'parking_fee', credential_kind: 'ticket', payments: 40, gross_cents: 200000, refunds_cents: 0, net_cents: 200000 },
    { kind: 'parking_fee', credential_kind: 'reservation', payments: 12, gross_cents: 60000, refunds_cents: 0, net_cents: 60000 },
  ],
  total_net_cents: 245000,
} satisfies Schemas['RevenueSummary'];

/** A weekly occupancy history (`bucket=1w`). The first bucket starts on a Monday before `from`. */
export const occupancyWeeklyFixture = {
  ...ANALYTICS_RANGE,
  granularity: '1w',
  points: [
    { bucket_start: '2026-09-28T00:00:00-04:00', occupied_avg: 52.4, available_avg: 47.6, effective_capacity_avg: 100, occupancy_pct: 52.4, samples: 2016 },
    { bucket_start: '2026-10-05T00:00:00-04:00', occupied_avg: 58.1, available_avg: 41.9, effective_capacity_avg: 100, occupancy_pct: 58.1, samples: 2016 },
  ],
} satisfies Schemas['OccupancyHistory'];

/** A reservation report grouped by week. The first week is clipped up to `from`. */
export const reservationPeriodsFixture = {
  from: '2026-11-04',
  to: '2026-11-22',
  group: 'week',
  totals: {
    created: 30,
    confirmed: 24,
    pending_payment: 1,
    awaiting_arrival: 3,
    checked_in: 2,
    completed: 18,
    cancelled_with_refund: 3,
    cancelled_without_refund: 1,
    expired_unpaid: 1,
    expired_no_show: 2,
    fee_revenue_cents: 270000,
    no_show_rate: 0.1,
  },
  periods: [
    {
      period_start: '2026-11-04',
      period_end: '2026-11-08',
      created: 12,
      confirmed: 10,
      pending_payment: 0,
      awaiting_arrival: 1,
      checked_in: 1,
      completed: 8,
      cancelled_with_refund: 1,
      cancelled_without_refund: 0,
      expired_unpaid: 0,
      expired_no_show: 1,
      fee_revenue_cents: 120000,
    },
    {
      period_start: '2026-11-09',
      period_end: '2026-11-15',
      created: 18,
      confirmed: 14,
      pending_payment: 1,
      awaiting_arrival: 2,
      checked_in: 1,
      completed: 10,
      cancelled_with_refund: 2,
      cancelled_without_refund: 1,
      expired_unpaid: 1,
      expired_no_show: 1,
      fee_revenue_cents: 150000,
    },
  ],
} satisfies Schemas['ReservationPeriods'];

/** A revenue report grouped by day: the whole-range lines plus one entry per period. */
export const revenueReportFixture = {
  ...ANALYTICS_RANGE,
  group: 'day',
  lines: revenueSummaryFixture.lines,
  total_net_cents: revenueSummaryFixture.total_net_cents,
  periods: [
    {
      period_start: '2026-11-21',
      period_end: '2026-11-21',
      lines: [
        { kind: 'reservation_fee', credential_kind: null, payments: 0, gross_cents: 0, refunds_cents: 15000, net_cents: -15000 },
        { kind: 'parking_fee', credential_kind: 'ticket', payments: 20, gross_cents: 100000, refunds_cents: 0, net_cents: 100000 },
        { kind: 'parking_fee', credential_kind: 'reservation', payments: 5, gross_cents: 25000, refunds_cents: 0, net_cents: 25000 },
      ],
      total_net_cents: 110000,
    },
    {
      period_start: '2026-11-22',
      period_end: '2026-11-22',
      lines: [
        { kind: 'reservation_fee', credential_kind: null, payments: 0, gross_cents: 0, refunds_cents: 0, net_cents: 0 },
        { kind: 'parking_fee', credential_kind: 'ticket', payments: 20, gross_cents: 100000, refunds_cents: 0, net_cents: 100000 },
        { kind: 'parking_fee', credential_kind: 'reservation', payments: 7, gross_cents: 35000, refunds_cents: 0, net_cents: 35000 },
      ],
      total_net_cents: 135000,
    },
  ],
} satisfies Schemas['RevenueReport'];

/** The 422 answer of an analytics read whose range is longer than 366 days. */
export const analyticsRangeInvalidErrorFixture = {
  error: {
    code: 'analytics.range_invalid',
    message: 'analytics range invalid',
    details: { reason: 'too_long' } satisfies Schemas['AnalyticsRangeInvalidDetails'],
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];

// Monitoring: reconciliation alerts, the admin refund and the audit log.

const ALERT_REFUND_ID = '0191a2b3-1111-7a00-8a00-000000000a01';
const ALERT_UNADMITTED_ID = '0191a2b3-1111-7a00-8a00-000000000a02';
const ALERT_OVERRUN_ID = '0191a2b3-1111-7a00-8a00-000000000a03';
const ALERT_DRIFT_ID = '0191a2b3-1111-7a00-8a00-000000000a04';
const ALERT_UNASSIGNED_ID = '0191a2b3-1111-7a00-8a00-000000000a08';
const ALERT_FINALIZE_ID = '0191a2b3-1111-7a00-8a00-000000000a05';
const ALERT_RESOLVED_ID = '0191a2b3-1111-7a00-8a00-000000000a06';
const ALERT_AUTO_ID = '0191a2b3-1111-7a00-8a00-000000000a07';
const FINALIZE_PAYMENT_ID = '0191a2b3-2222-7a00-8a00-000000000b01';
const DRIVER_ID = '0191a2b3-0000-7000-8000-0000000000d1';

const alertOpen = {
  state: 'open',
  resolved_at: null,
  resolved_by: null,
  automatic: false,
} as const;

const alertRefundFailed = {
  id: ALERT_REFUND_ID,
  kind: 'refund_failed',
  reason: 'duplicate_charge',
  opened_at: '2026-11-27T14:10:00Z',
  reservation_id: RESERVATION_ID,
  stay_id: null,
  payment_id: PAYMENT_ID,
  ...alertOpen,
} satisfies Schemas['AlertSummary'];

const alertUnadmitted = {
  id: ALERT_UNADMITTED_ID,
  kind: 'reservation_unadmitted',
  reason: null,
  opened_at: '2026-11-27T13:40:00Z',
  reservation_id: RESERVATION_ID,
  stay_id: null,
  payment_id: null,
  ...alertOpen,
} satisfies Schemas['AlertSummary'];

const alertOverrun = {
  id: ALERT_OVERRUN_ID,
  kind: 'stay_overrun',
  reason: null,
  opened_at: '2026-11-27T12:05:00Z',
  reservation_id: null,
  stay_id: STAY_ID,
  payment_id: null,
  ...alertOpen,
} satisfies Schemas['AlertSummary'];

const alertDrift = {
  id: ALERT_DRIFT_ID,
  kind: 'sensor_drift',
  reason: null,
  opened_at: '2026-11-27T11:30:00Z',
  reservation_id: null,
  stay_id: null,
  payment_id: null,
  ...alertOpen,
} satisfies Schemas['AlertSummary'];

const alertSpaceUnassigned = {
  id: ALERT_UNASSIGNED_ID,
  kind: 'space_unassigned',
  reason: 'no_space',
  opened_at: '2026-11-27T11:00:00Z',
  reservation_id: RESERVATION_ID,
  stay_id: null,
  payment_id: null,
  ...alertOpen,
} satisfies Schemas['AlertSummary'];

/** One open alert per kind, in the server order (newest first). The `refund_failed` one is a duplicate charge. */
export const alertListFixture = [alertRefundFailed, alertUnadmitted, alertOverrun, alertDrift, alertSpaceUnassigned] satisfies Schemas['AlertSummary'][];

/** A duplicate charge on a failed payment: refundable for the full amount. */
export const alertDetailDuplicateChargeFixture = {
  ...alertRefundFailed,
  details: { reservation_id: RESERVATION_ID, payment_id: PAYMENT_ID, reason: 'duplicate_charge' },
  resolution_note: null,
  refund: { payment_id: PAYMENT_ID, amount_cents: 15000, eligible: true, reason: null },
} satisfies Schemas['AlertDetail'];

/** A refund that the gateway made but the books could not finish: a second refund is refused. */
export const alertDetailFinalizeFailedFixture = {
  id: ALERT_FINALIZE_ID,
  kind: 'refund_failed',
  reason: 'finalize_failed',
  opened_at: '2026-11-27T10:20:00Z',
  reservation_id: RESERVATION_ID,
  stay_id: null,
  payment_id: FINALIZE_PAYMENT_ID,
  ...alertOpen,
  details: { reservation_id: RESERVATION_ID, refund_id: REFUND_ID, payment_id: FINALIZE_PAYMENT_ID, reason: 'finalize_failed' },
  resolution_note: null,
  refund: { payment_id: FINALIZE_PAYMENT_ID, amount_cents: 15000, eligible: false, reason: 'already_returned' },
} satisfies Schemas['AlertDetail'];

export const alertDetailDriftFixture = {
  ...alertDrift,
  details: { occupied: '12', sensor_occupied: '16', since: '2026-11-27T11:20:00Z' },
  resolution_note: null,
  refund: null,
} satisfies Schemas['AlertDetail'];

export const alertDetailOverrunFixture = {
  ...alertOverrun,
  details: { stay_id: STAY_ID, status: 'active', since: '2026-11-27T12:00:00Z' },
  resolution_note: null,
  refund: null,
} satisfies Schemas['AlertDetail'];

/** Resolved by an admin, with a note. */
export const alertResolvedFixture = {
  ...alertDrift,
  id: ALERT_RESOLVED_ID,
  state: 'resolved',
  resolved_at: '2026-11-27T12:00:00Z',
  resolved_by: { id: ADMIN_ID, email: 'admin@mypark.example' },
  automatic: false,
  details: { occupied: '12', sensor_occupied: '16', since: '2026-11-27T09:20:00Z' },
  resolution_note: 'Sensor 14 recalibrated on site.',
  refund: null,
} satisfies Schemas['AlertDetail'];

/** Resolved by the system (for example, the reservation was admitted afterwards). */
export const alertAutoResolvedFixture = {
  ...alertUnadmitted,
  id: ALERT_AUTO_ID,
  state: 'resolved',
  resolved_at: '2026-11-27T13:55:00Z',
  resolved_by: null,
  automatic: true,
  details: { reservation_id: RESERVATION_ID, refund_id: REFUND_ID },
  resolution_note: null,
  refund: null,
} satisfies Schemas['AlertDetail'];

/** The resolved view of the list: one resolved by the system, one by an admin (newest first). */
export const alertResolvedListFixture = [
  {
    id: ALERT_AUTO_ID,
    kind: 'reservation_unadmitted',
    reason: null,
    state: 'resolved',
    opened_at: '2026-11-27T13:40:00Z',
    resolved_at: '2026-11-27T13:55:00Z',
    reservation_id: RESERVATION_ID,
    stay_id: null,
    payment_id: null,
    resolved_by: null,
    automatic: true,
  },
  {
    id: ALERT_RESOLVED_ID,
    kind: 'sensor_drift',
    reason: null,
    state: 'resolved',
    opened_at: '2026-11-27T09:30:00Z',
    resolved_at: '2026-11-27T12:00:00Z',
    reservation_id: null,
    stay_id: null,
    payment_id: null,
    resolved_by: { id: ADMIN_ID, email: 'admin@mypark.example' },
    automatic: false,
  },
] satisfies Schemas['AlertSummary'][];

export const adminRefundResultFixture = {
  payment_id: PAYMENT_ID,
  refund: { id: REFUND_ID, status: 'pending', amount_cents: 15000, reason: 'admin_override' },
  resolved_alert_ids: [ALERT_REFUND_ID],
} satisfies Schemas['AdminRefundResult'];

/** An admin cancel with its reason, a driver login (no email: only admins carry one) and a system entry. */
export const auditPageFixture = [
  {
    id: 'MjAyNi0xMS0yN1QxNDozMDowMFp8MTIzNA',
    occurred_at: '2026-11-27T14:30:00Z',
    actor: { kind: 'admin', id: ADMIN_ID, email: 'admin@mypark.example' },
    action: 'reservation.cancelled_by_admin',
    entity_type: 'reservation',
    entity_id: RESERVATION_ID,
    reason: 'Driver called: the car broke down.',
    before: { status: 'confirmed' },
    after: { status: 'cancelled', refund: 'full' },
    request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9',
  },
  {
    id: 'MjAyNi0xMS0yN1QxNDoyMDowMFp8MTIzMw',
    occurred_at: '2026-11-27T14:20:00Z',
    actor: { kind: 'user', id: DRIVER_ID, email: null },
    action: 'auth.login',
    entity_type: 'session',
    entity_id: null,
    reason: null,
    before: null,
    after: null,
    request_id: '01HZX3V8Q2W9K7M4N5P6R7S8TA',
  },
  {
    id: 'MjAyNi0xMS0yN1QxNDowMDowMFp8MTIzMg',
    occurred_at: '2026-11-27T14:00:00Z',
    actor: { kind: 'system', id: null, email: null },
    action: 'reservation.expired_no_show',
    entity_type: 'reservation',
    entity_id: RESERVATION_ID,
    reason: null,
    before: { status: 'confirmed' },
    after: { status: 'expired_no_show' },
    request_id: null,
  },
] satisfies Schemas['AuditEntry'][];

/** The 409 answer of an admin refund of a seeded history payment. */
export const paymentNotRefundableErrorFixture = {
  error: {
    code: 'payment.not_refundable',
    message: 'payment not refundable',
    details: { reason: 'history' } satisfies Schemas['PaymentNotRefundableDetails'],
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];

/** The 409 answer of a resolve (or a refund naming `alert_id`) on an alert that is already resolved. */
export const alertAlreadyResolvedErrorFixture = {
  error: {
    code: 'alert.already_resolved',
    message: 'alert already resolved',
    details: { resolved_at: '2026-11-27T15:30:00Z' } satisfies Schemas['AlertAlreadyResolvedDetails'],
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];
