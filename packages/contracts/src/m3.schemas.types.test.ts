import { expectTypeOf, test } from 'vitest';
import type { components } from './openapi';
import type {
  ChangeVehicleRequest,
  CreateReservationRequest,
  HoldWindow,
  LatestPayment,
  PayPending,
  PayRequest,
  Quote,
  QuoteRequest,
  Receipt,
  Reservation,
  ReservationQr,
  ReservationRefund,
  ReservationSpace,
  ReservationStay,
  ReservationVehicle,
} from './index';

type Schemas = components['schemas'];

test('M3 schema types match the OpenAPI types', () => {
  expectTypeOf<Reservation>().toEqualTypeOf<Schemas['Reservation']>();
  expectTypeOf<ReservationSpace>().toEqualTypeOf<Schemas['ReservationSpace']>();
  expectTypeOf<ReservationVehicle>().toEqualTypeOf<Schemas['ReservationVehicle']>();
  expectTypeOf<HoldWindow>().toEqualTypeOf<Schemas['HoldWindow']>();
  expectTypeOf<LatestPayment>().toEqualTypeOf<Schemas['LatestPayment']>();
  expectTypeOf<ReservationRefund>().toEqualTypeOf<Schemas['ReservationRefund']>();
  expectTypeOf<ReservationStay>().toEqualTypeOf<Schemas['ReservationStay']>();
  expectTypeOf<Quote>().toEqualTypeOf<Schemas['Quote']>();
  expectTypeOf<QuoteRequest>().toEqualTypeOf<Schemas['QuoteRequest']>();
  expectTypeOf<CreateReservationRequest>().toEqualTypeOf<Schemas['CreateReservationRequest']>();
  expectTypeOf<ChangeVehicleRequest>().toEqualTypeOf<Schemas['ChangeVehicleRequest']>();
  expectTypeOf<PayRequest>().toEqualTypeOf<Schemas['PayRequest']>();
  expectTypeOf<PayPending>().toEqualTypeOf<Schemas['PayPending']>();
  expectTypeOf<ReservationQr>().toEqualTypeOf<Schemas['ReservationQr']>();
  expectTypeOf<Receipt>().toEqualTypeOf<Schemas['Receipt']>();
});
