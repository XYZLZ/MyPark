import { z } from 'zod';

/** A level or block reference in an admin space row. */
export const adminLayoutRefSchema = z.strictObject({ id: z.string(), code: z.string(), name: z.string() });

export const adminBlockSchema = z.strictObject({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  sort: z.number(),
  retired_at: z.string().nullable(),
  live_spaces: z.number(),
  /** First live space code in order. */
  first_code: z.string().nullable(),
  /** Last live space code in order. */
  last_code: z.string().nullable(),
});

export const adminLevelSchema = z.strictObject({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  sort: z.number(),
  retired_at: z.string().nullable(),
  live_spaces: z.number(),
  /** Live and retired blocks, ordered by sort then code. */
  blocks: z.array(adminBlockSchema),
});

export const overflowPlaceSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  /** The pasted maps link. */
  maps_url: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  /** `maps_url` when set, else a link built from the coordinates or the address. */
  map_url: z.string(),
  capacity: z.number(),
  active: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  retired_at: z.string().nullable(),
  /** Passes with status inside. */
  inside: z.number(),
  /** Passes issued and not yet expired plus those inside: what counts against capacity. */
  issued_today: z.number(),
});

export type AdminLayoutRef = z.output<typeof adminLayoutRefSchema>;
export type AdminBlock = z.output<typeof adminBlockSchema>;
export type AdminLevel = z.output<typeof adminLevelSchema>;
export type OverflowPlace = z.output<typeof overflowPlaceSchema>;
