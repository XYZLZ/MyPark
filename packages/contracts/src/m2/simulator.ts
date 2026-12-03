import { z } from 'zod';
import { QR_TOKEN_PATTERN } from '../m3/qr';
import { SPACE_CODE_PATTERN } from './spaces';

export const SIMULATOR_SCENARIOS = ['idle', 'weekday', 'weekend_peak', 'fill_to_full', 'sensor_drift', 'reservation_arrivals', 'no_show'] as const;
/** The scenarios the console offers: all of them since M3 (M3C-33 closes M2B-34). */
export const CONSOLE_SCENARIOS = ['idle', 'weekday', 'weekend_peak', 'fill_to_full', 'sensor_drift', 'reservation_arrivals', 'no_show'] as const;
export type ConsoleScenario = (typeof CONSOLE_SCENARIOS)[number];

export const CAR_ID_PATTERN = /^car-\d{6}$/;
/** The normalized form: 16 upper-case characters, no separators (mirrors the server's TicketCodePattern). */
const TICKET_CODE_PATTERN = /^[0-9A-Z]{16}$/;

export const simulatorStatusSchema = z.strictObject({
  scenario: z.enum(['', ...SIMULATOR_SCENARIOS]),
  running: z.boolean(),
  seed: z.number(),
  speed: z.number(),
  virtual_now: z.string(),
  cars_inside: z.number(),
  started_at: z.string().optional(),
  reached_full: z.boolean(),
});

export const simulatorEventSchema = z.strictObject({
  seq: z.number(),
  at: z.string(),
  device: z.string(),
  type: z.string(),
  result: z.string(),
  reason: z.string().optional(),
  car_id: z.string().optional(),
  /** Only on reservation QR cars: the kind, and sha256:<12 hex> of the token (never the token). */
  credential: z.literal('reservation_qr').optional(),
  credential_ref: z.string().optional(),
});

export const injectCarResultSchema = z.strictObject({ car_id: z.string().regex(CAR_ID_PATTERN) });
/** Body of the `leave` 202 response. */
export const emptyDataSchema = z.strictObject({});

// Request schemas: issue messages are `rule` or `rule:param`.
export const startScenarioSchema = z.strictObject({
  scenario: z.enum(CONSOLE_SCENARIOS, { error: 'oneof' }),
  speed: z
    .number({ error: 'required' })
    .int({ error: 'integer' })
    .min(1, { error: 'min:1' })
    .max(120, { error: 'max:120' })
    .default(30),
  seed: z.number().int({ error: 'integer' }).min(0, { error: 'min:0' }).optional(),
  start_at: z.iso.datetime({ offset: true, error: 'pattern' }).optional(),
});

export const stopScenarioSchema = z.strictObject({ drain: z.boolean().default(false) });

export const injectCarSchema = z
  .strictObject({
    credential: z.enum(['ticket', 'employee_card', 'reservation_qr'], { error: 'oneof' }),
    /** The gate credential of a reservation: sent only in the request body, never logged or stored. */
    qr: z.string().trim().regex(QR_TOKEN_PATTERN, { error: 'pattern' }).optional(),
    card: z.string().trim().max(32, { error: 'max:32' }).regex(/^EMP-\d{3}$/, { error: 'pattern' }).optional(),
    /** Park in this space (a code) instead of a server-picked one. */
    space: z.string().trim().toUpperCase().regex(SPACE_CODE_PATTERN, { error: 'pattern' }).optional(),
    /** A ticket the server already issued: the car is already inside. Groups, spaces and case are normalized first. */
    ticket_code: z
      .string()
      .transform((raw) => raw.replace(/[\s-]/g, '').toUpperCase())
      .pipe(z.string().regex(TICKET_CODE_PATTERN, { error: 'pattern' }))
      .optional(),
    hold: z.boolean().default(false),
    dwell_minutes: z.number().int({ error: 'integer' }).min(1, { error: 'min:1' }).max(600, { error: 'max:600' }).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.credential === 'employee_card' && !value.card) {
      ctx.addIssue({ code: 'custom', path: ['card'], message: 'required' });
    }
    if (value.credential === 'reservation_qr' && !value.qr) {
      ctx.addIssue({ code: 'custom', path: ['qr'], message: 'required' });
    }
    if (value.ticket_code) {
      if (value.credential !== 'ticket') ctx.addIssue({ code: 'custom', path: ['ticket_code'], message: 'excluded_unless' });
      if (value.space) ctx.addIssue({ code: 'custom', path: ['space'], message: 'excluded_with' });
      if (value.dwell_minutes !== undefined) ctx.addIssue({ code: 'custom', path: ['dwell_minutes'], message: 'excluded_with' });
    }
  })
  .transform((value): { credential: 'ticket' | 'employee_card' | 'reservation_qr'; card?: string; qr?: string; space?: string; ticket_code?: string; hold: boolean; dwell_minutes?: number } => {
    const { card, qr, ...rest } = value;
    if (value.credential === 'employee_card' && card) return { ...rest, card };
    if (value.credential === 'reservation_qr' && qr) return { ...rest, qr };
    return rest;
  });

export const leaveCarSchema = z.strictObject({ lose_ticket: z.boolean().default(false) });

export const sensorFaultSchema = z.strictObject({
  fault: z.enum(['stuck_occupied', 'stuck_free', 'silent', 'none'], { error: 'oneof' }),
});

export type SimulatorStatus = z.output<typeof simulatorStatusSchema>;
export type SimulatorEvent = z.output<typeof simulatorEventSchema>;
export type StartScenarioValues = z.output<typeof startScenarioSchema>;
export type InjectCarValues = z.output<typeof injectCarSchema>;
export type SensorFaultValues = z.output<typeof sensorFaultSchema>;
