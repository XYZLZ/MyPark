import type { components } from '../openapi';
import { adminReservationDetailFixture, adminStayDetailFixture } from './m4';
import { overflowPlacesFixture } from './layout';

type Schemas = components['schemas'];

/** Typed staff desk fixtures for client tests. Each `satisfies` its schema, so the contract cannot drift (no zod). */

const RESERVATION_ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';
const PASS_ID = '0191a2b3-5a5a-7b00-8c00-0000000000a1';
const STAFF = { id: '0191a2b3-0000-7000-8000-0000000000a1', name: 'Luis Matos' } satisfies Schemas['NamedRef'];

export const arrivalExceptionFixture = {
  id: '0191a2b3-ae00-7000-8000-000000000001',
  created_at: '2026-12-01T14:30:00Z',
  reservation_id: RESERVATION_ID,
  arrival_at: '2026-12-01T14:00:00Z',
  plate_display: 'A123456',
  driver_name: 'María Pérez',
  reason: 'Fila en la entrada',
  reopen_minutes: 10,
  reopened_window: { start: '2026-12-01T14:30:00Z', end: '2026-12-01T14:45:00Z' },
  previous_status: 'expired_no_show',
  created_by: { id: '0191a2b3-0000-7000-8000-0000000000ad', name: 'Ana Admin' },
  reservation_status: 'confirmed',
} satisfies Schemas['ArrivalException'];

export const reopenableReservationDetailFixture = {
  ...adminReservationDetailFixture,
  status: 'expired_no_show',
  cancelled_by: null,
  refund_reason: null,
  reopenable_until: '2026-12-01T16:00:00Z',
  refunds: [],
} satisfies Schemas['AdminReservationDetail'];

export const overflowPassFixture = {
  id: PASS_ID,
  place_id: overflowPlacesFixture[0]!.id,
  plate_display: 'A123456',
  delivery: 'email',
  status: 'issued',
  issued_at: '2026-12-01T15:00:00Z',
  expires_at: '2026-12-02T04:00:00Z',
  checked_in_at: null,
  checked_out_at: null,
  voided_at: null,
  issued_by: STAFF,
} satisfies Schemas['OverflowPass'];

export const deskTicketResultFixture = {
  stay: adminStayDetailFixture,
  ticket_code: 'ABCDEFGHJKMNPQRS',
} satisfies Schemas['DeskTicketResult'];

export const overflowPassResultFixture = {
  pass: overflowPassFixture,
  pass_code: 'ABCDEFGHJKMNPQRS',
  place: { ...overflowPlacesFixture[0]!, issued_today: 1 },
} satisfies Schemas['OverflowPassResult'];

export const deskEntryFixtures = [
  {
    kind: 'ticket',
    id: adminStayDetailFixture.id,
    at: '2026-12-01T15:01:00Z',
    plate_display: 'A123456',
    delivery: 'email',
    status: 'entry_pending',
    place: null,
    issued_by: STAFF,
  },
  {
    kind: 'ticket',
    id: '0191a2b3-f0a1-7b2c-9d3e-4f5a6b7c8d00',
    at: '2026-12-01T14:40:00Z',
    plate_display: 'B654321',
    delivery: 'print',
    status: 'exited',
    place: null,
    issued_by: STAFF,
  },
  {
    kind: 'pass',
    id: PASS_ID,
    at: '2026-12-01T15:00:00Z',
    plate_display: 'A123456',
    delivery: 'email',
    status: 'issued',
    place: { id: overflowPlacesFixture[0]!.id, name: overflowPlacesFixture[0]!.name },
    issued_by: STAFF,
  },
] satisfies Schemas['DeskEntry'][];

export const attendantMeFixture = {
  user: { id: '0191a2b3-0000-7000-8000-0000000000a2', first_name: 'Rosa', last_name: 'Díaz' },
  place: {
    id: overflowPlacesFixture[0]!.id,
    name: 'Parqueo Plaza Colonial',
    address: 'Calle Hostos 120, Zona Colonial, Santo Domingo',
    map_url: 'https://maps.app.goo.gl/abc123',
    capacity: 20,
    inside: 3,
    issued_today: 5,
  },
} satisfies Schemas['AttendantMe'];

export const passScanOkFixture = {
  outcome: 'ok',
  pass: {
    id: PASS_ID,
    plate_display: 'A123456',
    status: 'issued',
    issued_at: '2026-12-01T15:00:00Z',
    expires_at: '2026-12-02T04:00:00Z',
    checked_in_at: null,
    checked_out_at: null,
  },
  next_action: 'check_in',
} satisfies Schemas['PassScanResult'];
