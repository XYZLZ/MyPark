import { expectTypeOf, test } from 'vitest';
import type { z } from 'zod';
import type { components } from './openapi';
import {
  arrivalExceptionRequestSchema,
  arrivalExceptionSchema,
  attendantInviteRequestSchema,
  attendantMeSchema,
  attendantPassSchema,
  attendantSchema,
  deskEntrySchema,
  deskTicketRequestSchema,
  deskTicketResultSchema,
  namedRefSchema,
  overflowPassRequestSchema,
  overflowPassResultSchema,
  overflowPassSchema,
  passScanResultSchema,
} from './index';

type Schemas = components['schemas'];

test('staff desk response schemas match the OpenAPI types', () => {
  expectTypeOf<z.output<typeof namedRefSchema>>().toEqualTypeOf<Schemas['NamedRef']>();
  expectTypeOf<z.output<typeof arrivalExceptionSchema>>().toEqualTypeOf<Schemas['ArrivalException']>();
  expectTypeOf<z.output<typeof deskTicketResultSchema>>().toEqualTypeOf<Schemas['DeskTicketResult']>();
  expectTypeOf<z.output<typeof overflowPassSchema>>().toEqualTypeOf<Schemas['OverflowPass']>();
  expectTypeOf<z.output<typeof overflowPassResultSchema>>().toEqualTypeOf<Schemas['OverflowPassResult']>();
  expectTypeOf<z.output<typeof deskEntrySchema>>().toEqualTypeOf<Schemas['DeskEntry']>();
  expectTypeOf<z.output<typeof attendantSchema>>().toEqualTypeOf<Schemas['Attendant']>();
  expectTypeOf<z.output<typeof attendantMeSchema>>().toEqualTypeOf<Schemas['AttendantMe']>();
  expectTypeOf<z.output<typeof attendantPassSchema>>().toEqualTypeOf<Schemas['AttendantPass']>();
  expectTypeOf<z.output<typeof passScanResultSchema>>().toEqualTypeOf<Schemas['PassScanResult']>();
});

// The OpenAPI request types mark defaulted fields (`locale`, `reopen_minutes`) as required, because the
// generator describes the server's view. A form may omit them, so the zod input makes them optional.
// Pinned deliberately: only that one field differs.
test('staff desk request schemas match the OpenAPI types except for defaulted fields', () => {
  type Optional<T, K extends keyof T> = Omit<T, K> & { [P in K]?: T[P] | undefined };
  // Mutual assignability: the intersection from Optional is never "equal" to a flat object type.
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
  expectTypeOf<Same<z.input<typeof arrivalExceptionRequestSchema>, Optional<Schemas['ArrivalExceptionRequest'], 'reopen_minutes'>>>().toEqualTypeOf<true>();
  expectTypeOf<Same<z.input<typeof deskTicketRequestSchema>, Optional<Schemas['DeskTicketRequest'], 'locale'>>>().toEqualTypeOf<true>();
  expectTypeOf<Same<z.input<typeof overflowPassRequestSchema>, Optional<Schemas['OverflowPassRequest'], 'locale'>>>().toEqualTypeOf<true>();
  expectTypeOf<Same<z.input<typeof attendantInviteRequestSchema>, Optional<Schemas['AttendantInviteRequest'], 'locale'>>>().toEqualTypeOf<true>();
});
