import { z } from 'zod';

/** Space, level and block codes: upper-case letters, digits and hyphens, 1 to 10 characters. */
export const SPACE_CODE_PATTERN = /^[A-Z0-9-]{1,10}$/;

/** A typed code in an admin form: trimmed and upper-cased like the server does, then checked against the pattern. */
export const layoutCodeSchema = z.string().trim().toUpperCase().regex(SPACE_CODE_PATTERN, { error: 'pattern' });

export const spaceStateSchema = z.strictObject({
  code: z.string(),
  state: z.enum(['free', 'occupied', 'out_of_service']),
  kind: z.enum(['standard', 'accessible']),
  /** Level code. */
  level: z.string(),
  /** Block code within the level. */
  block: z.string(),
  /** Always false until reservations are assigned a space. */
  reserved: z.boolean(),
});

/** A delta item: only the state changes. */
export const spaceDeltaSchema = z.strictObject({
  code: z.string(),
  state: z.enum(['free', 'occupied', 'out_of_service']),
});

export const blockRefSchema = z.strictObject({ code: z.string(), name: z.string() });

export const levelRefSchema = z.strictObject({
  code: z.string(),
  name: z.string(),
  blocks: z.array(blockRefSchema),
});

export const lotSpacesSchema = z.strictObject({
  levels: z.array(levelRefSchema),
  spaces: z.array(spaceStateSchema),
});

/** Payload of the `spaces` SSE event: a full snapshot with the layout, or a delta of state changes. */
export const spacesEventSchema = z.discriminatedUnion('full', [
  z.strictObject({ full: z.literal(true), levels: z.array(levelRefSchema), spaces: z.array(spaceStateSchema) }),
  z.strictObject({ full: z.literal(false), spaces: z.array(spaceDeltaSchema) }),
]);

export type SpaceState = z.output<typeof spaceStateSchema>;
export type SpaceStatus = SpaceState['state'];
export type SpaceDelta = z.output<typeof spaceDeltaSchema>;
export type BlockRef = z.output<typeof blockRefSchema>;
export type LevelRef = z.output<typeof levelRefSchema>;
export type LotSpaces = z.output<typeof lotSpacesSchema>;
export type SpacesEvent = z.output<typeof spacesEventSchema>;
