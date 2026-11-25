import { expect, expectTypeOf, test } from 'vitest';
import { ERROR_CODES } from './error-codes';
import type { components, paths } from './openapi';
import type {
  AdminAlertsEvent,
  AdminCancelRequest,
  AdminDashboard,
  AdminLot,
  AdminReservation,
  AdminReservationDetail,
  AdminReservationEvent,
  AdminSpace,
  AdminStay,
  AdminStayDetail,
  LostTicketResult,
  LotClosure,
  OpeningHours,
  ScheduleClosureRequest,
  ScheduleClosureResult,
  SystemStatus,
  UpdateLotRequest,
} from './index';

type Schemas = components['schemas'];

test('every M4 ops path exists', () => {
  expectTypeOf<paths['/v1/admin/dashboard']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/stream']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/reservations']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/reservations/{id}']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/reservations/{id}/cancel']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/stays']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/stays/{id}']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/stays/{id}/lost-ticket']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/stays/{id}/force-close']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot']['patch']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot/closures']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot/closures']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot/closures/{id}/end']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/lot/closures/{id}/cancel']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/spaces']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/spaces/{code}/out-of-service']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/spaces/{code}/in-service']['post']>().not.toBeNever();
});

test('M4 schema types match the OpenAPI types', () => {
  expectTypeOf<AdminDashboard>().toEqualTypeOf<Schemas['AdminDashboard']>();
  expectTypeOf<AdminReservation>().toEqualTypeOf<Schemas['AdminReservation']>();
  expectTypeOf<AdminReservationDetail>().toEqualTypeOf<Schemas['AdminReservationDetail']>();
  expectTypeOf<AdminStay>().toEqualTypeOf<Schemas['AdminStay']>();
  expectTypeOf<AdminStayDetail>().toEqualTypeOf<Schemas['AdminStayDetail']>();
  expectTypeOf<LostTicketResult>().toEqualTypeOf<Schemas['LostTicketResult']>();
  expectTypeOf<AdminLot>().toEqualTypeOf<Schemas['AdminLot']>();
  expectTypeOf<LotClosure>().toEqualTypeOf<Schemas['LotClosure']>();
  expectTypeOf<ScheduleClosureResult>().toEqualTypeOf<Schemas['ScheduleClosureResult']>();
  expectTypeOf<AdminSpace>().toEqualTypeOf<Schemas['AdminSpace']>();
  expectTypeOf<SystemStatus>().toEqualTypeOf<Schemas['SystemStatus']>();
  expectTypeOf<AdminAlertsEvent>().toEqualTypeOf<Schemas['AdminAlertsEvent']>();
  expectTypeOf<AdminReservationEvent>().toEqualTypeOf<Schemas['AdminReservationEvent']>();
  expectTypeOf<OpeningHours>().toEqualTypeOf<Schemas['OpeningHours']>();
  expectTypeOf<AdminCancelRequest>().toEqualTypeOf<Schemas['AdminCancelRequest']>();
  expectTypeOf<ScheduleClosureRequest>().toEqualTypeOf<Schemas['ScheduleClosureRequest']>();
  expectTypeOf<UpdateLotRequest>().toEqualTypeOf<Schemas['UpdateLotRequest']>();
});

test('AdminDashboard keys match the zod output', () => {
  expectTypeOf<keyof AdminDashboard>().toEqualTypeOf<keyof Schemas['AdminDashboard']>();
});

test('ERROR_CODES includes the M4 ops codes', () => {
  expect(ERROR_CODES).toEqual(
    expect.arrayContaining([
      'admin.reason_required',
      'reservation.not_cancellable',
      'reservation.facility_closed',
      'stay.not_found',
      'stay.not_closable',
      'stay.not_ticket',
      'lot.closure_overlaps',
      'lot.closure_invalid',
      'lot.closure_not_active',
      'lot.closure_not_upcoming',
      'lot.closure_not_found',
      'space.not_found',
    ]),
  );
});

test('ERROR_CODES includes the M4 config codes', () => {
  expect(ERROR_CODES).toEqual(
    expect.arrayContaining([
      'tariff.effective_from_invalid',
      'device.not_found',
      'device.name_taken',
      'device.revoked',
      'device.fleet_managed',
      'card.not_found',
      'card.uid_taken',
      'user.not_found',
      'user.not_suspendable',
      'account.deletion_blocked',
    ]),
  );
});
