import type { components } from '../openapi';
import { availabilityReducedFixture } from './m2';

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
  if (n >= 278) return { code, kind, status: 'out_of_service', sensor_state: null, sensor_updated_at: null };
  const occupied = n <= 66;
  return {
    code,
    kind,
    status: occupied ? 'occupied' : 'free',
    sensor_state: occupied ? 'occupied' : 'free',
    sensor_updated_at: '2026-11-15T14:47:00Z',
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
