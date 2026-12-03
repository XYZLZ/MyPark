import { expect, expectTypeOf, test } from 'vitest';
import { ERROR_CODES } from './error-codes';
import { ALERT_KINDS } from './m4/monitoring';
import type { components, paths } from './openapi';
import type {
  AdminAlertsEvent,
  AdminRefundRequest,
  AdminRefundResult,
  AlertAlreadyResolvedDetails,
  AlertDetail,
  AlertKind,
  AlertState,
  AlertSummary,
  AuditEntry,
  NotRefundableReason,
  PaymentNotRefundableDetails,
  RefundEligibility,
  ResolveAlertRequest,
  AdminCancelRequest,
  AdminDashboard,
  AdminDevice,
  AdminLot,
  AdminReservation,
  AdminReservationDetail,
  SpaceHistoryEntry,
  AdminReservationEvent,
  AdminSpace,
  AdminStay,
  AdminStayDetail,
  AdminUserDetail,
  AdminUserSummary,
  AdminVehicle,
  CreateDeviceRequest,
  CreatePolicyRequest,
  CreateTariffRequest,
  DeletionBlockedDetails,
  DeviceSecretResult,
  EmployeeCard,
  InviteAdminRequest,
  LostTicketResult,
  LotClosure,
  OpeningHours,
  PolicyValues,
  PolicyVersion,
  RegisterCardRequest,
  ScheduleClosureRequest,
  ScheduleClosureResult,
  SuspendResult,
  SystemStatus,
  TariffValues,
  TariffVersion,
  UpdateLotRequest,
  Heatmap,
  OccupancyHistory,
  Peaks,
  ReservationMetrics,
  ReservationPeriod,
  ReservationPeriods,
  RevenuePeriod,
  RevenueReport,
  RevenueSummary,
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
  expectTypeOf<SpaceHistoryEntry>().toEqualTypeOf<Schemas['SpaceHistoryEntry']>();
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

test('every M4 config path exists', () => {
  expectTypeOf<paths['/v1/admin/tariffs']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/tariffs']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/policies']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/policies']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/devices']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/devices']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/devices/{id}/rotate-key']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/devices/{id}/disable']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/employee-cards']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/employee-cards']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/employee-cards/{id}/revoke']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/employee-cards/{id}/stays']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/users']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/users/{id}']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/users/{id}/suspend']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/users/{id}/reactivate']['post']>().not.toBeNever();
  expectTypeOf<409>().toExtend<keyof paths['/v1/me']['delete']['responses']>();
});

test('M4 config schema types match the OpenAPI types', () => {
  expectTypeOf<TariffValues>().toEqualTypeOf<Schemas['TariffValues']>();
  expectTypeOf<TariffVersion>().toEqualTypeOf<Schemas['TariffVersion']>();
  expectTypeOf<PolicyValues>().toEqualTypeOf<Schemas['PolicyValues']>();
  expectTypeOf<PolicyVersion>().toEqualTypeOf<Schemas['PolicyVersion']>();
  expectTypeOf<AdminDevice>().toEqualTypeOf<Schemas['AdminDevice']>();
  expectTypeOf<DeviceSecretResult>().toEqualTypeOf<Schemas['DeviceSecretResult']>();
  expectTypeOf<EmployeeCard>().toEqualTypeOf<Schemas['EmployeeCard']>();
  expectTypeOf<AdminUserSummary>().toEqualTypeOf<Schemas['AdminUserSummary']>();
  expectTypeOf<AdminUserDetail>().toEqualTypeOf<Schemas['AdminUserDetail']>();
  expectTypeOf<AdminVehicle>().toEqualTypeOf<Schemas['AdminVehicle']>();
  expectTypeOf<SuspendResult>().toEqualTypeOf<Schemas['SuspendResult']>();
  expectTypeOf<DeletionBlockedDetails>().toEqualTypeOf<Schemas['DeletionBlockedDetails']>();
});

test('M4 config request types match the OpenAPI types', () => {
  expectTypeOf<CreateTariffRequest>().toEqualTypeOf<Schemas['CreateTariffRequest']>();
  // The fixed values are literals in zod and plain integers (minimum = maximum) in OpenAPI, so the zod output is the narrower type.
  expectTypeOf<CreatePolicyRequest>().toExtend<Schemas['CreatePolicyRequest']>();
  expectTypeOf<CreateDeviceRequest>().toEqualTypeOf<Schemas['CreateDeviceRequest']>();
  expectTypeOf<RegisterCardRequest>().toEqualTypeOf<Schemas['RegisterCardRequest']>();
  // `locale` has a server default, so OpenAPI types it required while zod leaves it optional.
  expectTypeOf<Schemas['CreateAdminRequest']>().toExtend<InviteAdminRequest>();
});

test('key sets match the zod output', () => {
  expectTypeOf<keyof TariffVersion>().toEqualTypeOf<keyof Schemas['TariffVersion']>();
  expectTypeOf<keyof AdminUserDetail>().toEqualTypeOf<keyof Schemas['AdminUserDetail']>();
  expectTypeOf<keyof DeviceSecretResult>().toEqualTypeOf<keyof Schemas['DeviceSecretResult']>();
});

test('ERROR_CODES includes the M4 analytics code', () => {
  expect(ERROR_CODES).toContain('analytics.range_invalid');
});

test('ERROR_CODES includes the M4 monitoring codes', () => {
  expect(ERROR_CODES).toEqual(
    expect.arrayContaining(['alert.not_found', 'alert.already_resolved', 'payment.not_refundable']),
  );
});

test('every M4 analytics path exists', () => {
  expectTypeOf<paths['/v1/admin/analytics/occupancy']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/occupancy.csv']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/heatmap']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/heatmap.csv']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/peaks']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/peaks.csv']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/reservations']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/reservations.csv']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/revenue']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/analytics/revenue.csv']['get']>().not.toBeNever();
});

test('M4 analytics key sets match the zod output', () => {
  expectTypeOf<keyof OccupancyHistory>().toEqualTypeOf<keyof Schemas['OccupancyHistory']>();
  expectTypeOf<keyof Heatmap>().toEqualTypeOf<keyof Schemas['Heatmap']>();
  expectTypeOf<keyof Peaks>().toEqualTypeOf<keyof Schemas['Peaks']>();
  expectTypeOf<keyof ReservationMetrics>().toEqualTypeOf<keyof Schemas['ReservationMetrics']>();
  expectTypeOf<keyof RevenueSummary>().toEqualTypeOf<keyof Schemas['RevenueSummary']>();
});

test('M4 analytics zod types are assignable to the OpenAPI types', () => {
  expectTypeOf<OccupancyHistory>().toEqualTypeOf<Schemas['OccupancyHistory']>();
  expectTypeOf<Peaks>().toEqualTypeOf<Schemas['Peaks']>();
  expectTypeOf<RevenueSummary>().toEqualTypeOf<Schemas['RevenueSummary']>();
});

test('M5 analytics key sets match the zod output', () => {
  expectTypeOf<keyof ReservationPeriods>().toEqualTypeOf<keyof Schemas['ReservationPeriods']>();
  expectTypeOf<keyof ReservationPeriod>().toEqualTypeOf<keyof Schemas['ReservationPeriod']>();
  expectTypeOf<keyof RevenueReport>().toEqualTypeOf<keyof Schemas['RevenueReport']>();
  expectTypeOf<keyof RevenuePeriod>().toEqualTypeOf<keyof Schemas['RevenuePeriod']>();
});

test('M5 analytics zod types are assignable to the OpenAPI types', () => {
  expectTypeOf<ReservationPeriods>().toEqualTypeOf<Schemas['ReservationPeriods']>();
  expectTypeOf<ReservationPeriod>().toEqualTypeOf<Schemas['ReservationPeriod']>();
  expectTypeOf<RevenueReport>().toEqualTypeOf<Schemas['RevenueReport']>();
  expectTypeOf<RevenuePeriod>().toEqualTypeOf<Schemas['RevenuePeriod']>();
});

test('every analytics route declares its filter parameters', () => {
  type Query<Op> = Op extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;
  type Keys<P extends keyof paths> = keyof Query<paths[P]['get']>;
  expectTypeOf<Keys<'/v1/admin/analytics/occupancy'>>().toEqualTypeOf<'from' | 'to' | 'bucket' | 'weekdays' | 'hour_from' | 'hour_to'>();
  expectTypeOf<Keys<'/v1/admin/analytics/occupancy.csv'>>().toEqualTypeOf<'from' | 'to' | 'bucket' | 'weekdays' | 'hour_from' | 'hour_to'>();
  expectTypeOf<Keys<'/v1/admin/analytics/heatmap'>>().toEqualTypeOf<'from' | 'to' | 'weekdays' | 'hour_from' | 'hour_to'>();
  expectTypeOf<Keys<'/v1/admin/analytics/heatmap.csv'>>().toEqualTypeOf<'from' | 'to' | 'weekdays' | 'hour_from' | 'hour_to'>();
  expectTypeOf<Keys<'/v1/admin/analytics/peaks'>>().toEqualTypeOf<'from' | 'to' | 'n' | 'weekdays'>();
  expectTypeOf<Keys<'/v1/admin/analytics/peaks.csv'>>().toEqualTypeOf<'from' | 'to' | 'n' | 'weekdays'>();
  expectTypeOf<Keys<'/v1/admin/analytics/reservations'>>().toEqualTypeOf<'from' | 'to' | 'status' | 'refund_reason' | 'group'>();
  expectTypeOf<Keys<'/v1/admin/analytics/reservations.csv'>>().toEqualTypeOf<'from' | 'to' | 'status' | 'refund_reason' | 'group'>();
  expectTypeOf<Keys<'/v1/admin/analytics/revenue'>>().toEqualTypeOf<'from' | 'to' | 'source' | 'method' | 'group'>();
  expectTypeOf<Keys<'/v1/admin/analytics/revenue.csv'>>().toEqualTypeOf<'from' | 'to' | 'source' | 'method' | 'group'>();
});

test('every M4 monitoring path exists', () => {
  expectTypeOf<paths['/v1/admin/reconciliation']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/reconciliation/{id}']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/reconciliation/{id}/resolve']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/payments/{id}/refund']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/audit']['get']>().not.toBeNever();
});

test('M4 monitoring enum types equal the generated unions', () => {
  expectTypeOf<AlertKind>().toEqualTypeOf<Schemas['AlertKind']>();
  expectTypeOf<AlertState>().toEqualTypeOf<Schemas['AlertState']>();
  expectTypeOf<NotRefundableReason>().toEqualTypeOf<Schemas['NotRefundableReason']>();
  const kinds: readonly Schemas['AlertKind'][] = ALERT_KINDS;
  expect(kinds).toHaveLength(5);
});

test('M4 monitoring key sets match the zod output', () => {
  expectTypeOf<keyof AlertSummary>().toEqualTypeOf<keyof Schemas['AlertSummary']>();
  expectTypeOf<keyof AlertDetail>().toEqualTypeOf<keyof Schemas['AlertDetail']>();
  expectTypeOf<keyof RefundEligibility>().toEqualTypeOf<keyof Schemas['RefundEligibility']>();
  expectTypeOf<keyof AdminRefundResult>().toEqualTypeOf<keyof Schemas['AdminRefundResult']>();
  expectTypeOf<keyof AuditEntry>().toEqualTypeOf<keyof Schemas['AuditEntry']>();
});

test('M4 monitoring zod types match the OpenAPI types', () => {
  expectTypeOf<AdminRefundResult>().toEqualTypeOf<Schemas['AdminRefundResult']>();
  expectTypeOf<ResolveAlertRequest>().toEqualTypeOf<Schemas['ResolveAlertRequest']>();
  expectTypeOf<AdminRefundRequest>().toEqualTypeOf<Schemas['AdminRefundRequest']>();
  expectTypeOf<PaymentNotRefundableDetails>().toEqualTypeOf<Schemas['PaymentNotRefundableDetails']>();
  expectTypeOf<AlertAlreadyResolvedDetails>().toEqualTypeOf<Schemas['AlertAlreadyResolvedDetails']>();
  expectTypeOf<AlertSummary>().toEqualTypeOf<Schemas['AlertSummary']>();
});

test('the admin spaces list takes status, q, limit and cursor', () => {
  type Query = NonNullable<paths['/v1/admin/spaces']['get']['parameters']['query']>;
  expectTypeOf<Query>().toHaveProperty('status');
  expectTypeOf<Query>().toHaveProperty('q');
  expectTypeOf<Query>().toHaveProperty('limit');
  expectTypeOf<Query>().toHaveProperty('cursor');
});

test('client spaces and places contract types', () => {
  expectTypeOf<Schemas['SpaceState']>().toHaveProperty('block');
  expectTypeOf<Schemas['SpaceState']['kind']>().toEqualTypeOf<'standard' | 'accessible'>();
  expectTypeOf<Schemas['AdminLevel']['blocks'][number]['first_code']>().toEqualTypeOf<string | null>();
  expectTypeOf<Schemas['AdminBlock']['last_code']>().toEqualTypeOf<string | null>();
  expectTypeOf<Schemas['AdminSpace']['retired_at']>().toEqualTypeOf<string | null>();
  expectTypeOf<NonNullable<paths['/v1/admin/spaces']['get']['parameters']['query']>['status']>().toEqualTypeOf<
    'free' | 'occupied' | 'out_of_service' | 'retired' | undefined
  >();
  expectTypeOf<Extract<Schemas['SpacesEvent'], { full: true }>['levels']>().toEqualTypeOf<Schemas['SpaceLevelRef'][]>();
  expectTypeOf<Extract<Schemas['SpacesEvent'], { full: false }>['spaces']>().toEqualTypeOf<Schemas['SpaceDelta'][]>();
  expectTypeOf<Schemas['OverflowPlace']['latitude']>().toEqualTypeOf<number | null>();
});

test('assigned space admin contract types', () => {
  expectTypeOf<Schemas['AdminReservationDetail']['space']>().toEqualTypeOf<Schemas['ReservationSpace'] | null>();
  expectTypeOf<Schemas['AdminReservationDetail']['accessible']>().toEqualTypeOf<boolean>();
  expectTypeOf<Schemas['AdminReservationDetail']['space_history'][number]['reason']>().toEqualTypeOf<
    'initial' | 'occupied' | 'out_of_service' | 'retired' | 'space_freed' | 'kind_changed'
  >();
  expectTypeOf<Schemas['SpaceHistoryEntry']['from']>().toEqualTypeOf<string | null>();
  expectTypeOf<Schemas['SpaceHistoryEntry']['to']>().toEqualTypeOf<string | null>();
  expectTypeOf<Schemas['AlertKind']>().toEqualTypeOf<
    'reservation_unadmitted' | 'refund_failed' | 'sensor_drift' | 'stay_overrun' | 'space_unassigned'
  >();
});

test('ERROR_CODES includes the staff desk codes', () => {
  expect(ERROR_CODES).toEqual(
    expect.arrayContaining([
      'arrival_exception.not_eligible',
      'arrival_exception.exists',
      'overflow_pass.not_found',
      'overflow_pass.place_full',
      'overflow_pass.place_unavailable',
      'overflow_pass.invalid_state',
      'overflow_pass.expired',
      'attendant.not_found',
      'attendant.place_unavailable',
    ]),
  );
});

test('staff desk contract types', () => {
  expectTypeOf<Schemas['AdminReservationDetail']['arrival_exception']>().toEqualTypeOf<Schemas['ArrivalException'] | null>();
  expectTypeOf<Schemas['AdminReservationDetail']['reopenable_until']>().toEqualTypeOf<string | null>();
  expectTypeOf<Schemas['OverflowPlace']['inside']>().toEqualTypeOf<number>();
  expectTypeOf<Schemas['OverflowPlace']['issued_today']>().toEqualTypeOf<number>();
  expectTypeOf<Schemas['PassScanResult']['outcome']>().toEqualTypeOf<'ok' | 'unknown' | 'wrong_place' | 'void' | 'exited' | 'expired'>();
  expectTypeOf<Schemas['PassScanResult']['next_action']>().toEqualTypeOf<'check_in' | 'check_out' | null>();
  expectTypeOf<Schemas['DeskTicketRequest']['delivery']>().toEqualTypeOf<'email' | 'print'>();
  expectTypeOf<Schemas['OverflowPassRequest']['delivery']>().toEqualTypeOf<'email' | 'print'>();
  expectTypeOf<Schemas['OverflowPass']['status']>().toEqualTypeOf<'issued' | 'inside' | 'exited' | 'void'>();
  expectTypeOf<Schemas['ArrivalException']['previous_status']>().toEqualTypeOf<'confirmed' | 'expired_no_show'>();
  expectTypeOf<Schemas['DeskEntry']['kind']>().toEqualTypeOf<'ticket' | 'pass'>();
  expectTypeOf<Schemas['Attendant']['status']>().toEqualTypeOf<'pending_verification' | 'active' | 'suspended'>();
  expectTypeOf<Schemas['User']['role']>().toEqualTypeOf<'driver' | 'admin' | 'attendant'>();
  expectTypeOf<Schemas['DeskTicketResult']['stay']>().toEqualTypeOf<Schemas['AdminStayDetail']>();
  expectTypeOf<paths['/v1/admin/reservations/{id}/arrival-exceptions']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/arrival-exceptions']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/desk/tickets']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/desk/overflow-passes']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/desk/history']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/overflow-places/{id}/passes']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/overflow-passes/{id}/void']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/overflow-places/{id}/attendants']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/overflow-places/{id}/attendants']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/admin/attendants/{id}/revoke']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/attendant/me']['get']>().not.toBeNever();
  expectTypeOf<paths['/v1/attendant/passes/scan']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/attendant/passes/{id}/check-in']['post']>().not.toBeNever();
  expectTypeOf<paths['/v1/attendant/passes/{id}/check-out']['post']>().not.toBeNever();
});
