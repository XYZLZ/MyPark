import { z } from 'zod';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const OPEN_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A closing time may be the end of the day, `24:00`. */
const CLOSE_PATTERN = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Rule `after`: `close` is strictly later than `open`. Both are zero-padded `HH:MM`, so a string compare is a time compare. */
export function isAfter(open: string, close: string): boolean {
  return close > open;
}

const closedDaySchema = z.strictObject({ closed: z.literal(true) });

const openDaySchema = z
  .strictObject({
    open: z.string({ error: 'required' }).regex(OPEN_PATTERN, { error: 'pattern' }),
    close: z.string({ error: 'required' }).regex(CLOSE_PATTERN, { error: 'pattern' }),
  })
  .superRefine((day, ctx) => {
    if (!isAfter(day.open, day.close)) ctx.addIssue({ code: 'custom', path: ['close'], message: 'after:open' });
  });

/** A closed day, or an opening and a closing time in the lot time zone. */
export const dayHoursSchema = z.union([closedDaySchema, openDaySchema], {
  error: (issue) => (issue.input === undefined ? 'required' : 'oneof'),
});

export const weeklyHoursSchema = z.strictObject({
  mon: dayHoursSchema,
  tue: dayHoursSchema,
  wed: dayHoursSchema,
  thu: dayHoursSchema,
  fri: dayHoursSchema,
  sat: dayHoursSchema,
  sun: dayHoursSchema,
});

/** `weekly` is present only when `always_open` is false; the update request enforces that pairing. */
export const openingHoursSchema = z.strictObject({
  always_open: z.boolean(),
  weekly: weeklyHoursSchema.optional(),
});

export type DayHours = z.output<typeof dayHoursSchema>;
export type WeeklyHours = z.output<typeof weeklyHoursSchema>;
export type OpeningHours = z.output<typeof openingHoursSchema>;
