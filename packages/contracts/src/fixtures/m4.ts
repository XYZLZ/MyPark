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
