import { z } from 'zod';
import { RESERVATION_STATUSES } from './reservation';

// Loose objects: error `details` may carry more keys than the client reads.
export const blockedUntilDetailsSchema = z.object({ blocked_until: z.string() });
export const invalidStateDetailsSchema = z.object({ status: z.enum(RESERVATION_STATUSES) });
