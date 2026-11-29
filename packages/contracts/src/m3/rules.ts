import type { Reservation, ReservationSpace } from './reservation';
import { ACTIVE_FOR_CREATE } from './reservation';

/** Client constant: no policy endpoint exposes the booking horizon (M3C-18). */
export const BOOKING_HORIZON_DAYS = 7;
export const LOT_TIME_ZONE = 'America/Santo_Domingo';
/** Santo Domingo has no DST, so the offset is fixed. */
export const LOT_UTC_OFFSET = '-04:00';

const MINUTE_MS = 60_000;
const STEP_MS = 5 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

const lotDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: LOT_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function ceil5(at: number): number {
  return Math.ceil(at / STEP_MS) * STEP_MS;
}

function floor5(at: number): number {
  return Math.floor(at / STEP_MS) * STEP_MS;
}

export function defaultArrival(now: number): number {
  return ceil5(now + 30 * MINUTE_MS);
}

export function arrivalBounds(now: number): { earliest: number; latest: number } {
  return { earliest: ceil5(now), latest: floor5(now + BOOKING_HORIZON_DAYS * DAY_MS) };
}

/** `YYYY-MM-DD` in Santo Domingo, whatever the machine time zone is. */
export function lotDayKey(at: number): string {
  const parts = lotDayFormat.formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Today through today + 7 lot days. */
export function dayChips(now: number): string[] {
  const days = Array.from({ length: BOOKING_HORIZON_DAYS + 1 }, (_, i) => lotDayKey(now + i * DAY_MS));
  // A day with no bookable mark (ceil5(now) already past lot midnight) is not offered.
  return days.filter((day) => arrivalOptions(day, now).length > 0);
}

export function lotInstant(day: string, hour: number, minute: number): number {
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return Date.parse(`${day}T${hh}:${mm}:00${LOT_UTC_OFFSET}`);
}

/** Lot-local hours of `day` with their allowed 5-minute marks; empty hours are dropped. */
export function arrivalOptions(day: string, now: number): { hour: number; minutes: number[] }[] {
  const { earliest, latest } = arrivalBounds(now);
  const options: { hour: number; minutes: number[] }[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const minutes: number[] = [];
    for (let minute = 0; minute < 60; minute += 5) {
      const at = lotInstant(day, hour, minute);
      if (at >= earliest && at <= latest) minutes.push(minute);
    }
    if (minutes.length > 0) options.push({ hour, minutes });
  }
  return options;
}

export function toArrivalIso(at: number): string {
  const day = lotDayKey(at);
  const local = new Date(at - 4 * 60 * MINUTE_MS).toISOString(); // UTC fields of the lot-local wall clock
  return `${day}T${local.slice(11, 19)}${LOT_UTC_OFFSET}`;
}

/** Suggested arrival when there is no space now (design §5.6). */
export function suggestNoSpaceArrival(now: number): number {
  return ceil5(now) + 20 * MINUTE_MS;
}

export function secondsLeft(dueAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(dueAt) - now) / 1000));
}

export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const COUNTDOWN_THRESHOLDS = [300, 60, 0] as const;

/** The threshold `next` just reached going down from `prev`, if any (M3C-30). */
export function crossedThreshold(prev: number, next: number): 300 | 60 | 0 | null {
  // Ascending, so a jump past several thresholds announces the most urgent one.
  for (const t of [...COUNTDOWN_THRESHOLDS].reverse()) {
    if (prev > t && next <= t) return t;
  }
  return null;
}

/** `Retry-After` seconds as a poll delay: an integer clamped to 1-10 s, else 2 s (M3C-9). */
export function pollDelayMs(retryAfter: string | null): number {
  if (retryAfter === null || !/^\d+$/.test(retryAfter)) return 2000;
  return Math.min(10, Math.max(1, Number(retryAfter))) * 1000;
}

export function cancelOutcome(
  r: Pick<Reservation, 'status' | 'arrival_at'>,
  now: number,
): 'refund' | 'no_refund' | 'no_charge' | 'not_allowed' {
  if (r.status === 'pending_payment') return 'no_charge';
  if (r.status === 'confirmed') return now < Date.parse(r.arrival_at) ? 'refund' : 'no_refund';
  return 'not_allowed';
}

export function canChangeVehicle(r: Pick<Reservation, 'status' | 'arrival_at'>, now: number): boolean {
  return r.status === 'confirmed' && now < Date.parse(r.arrival_at);
}

/** `checked_in` first, then ascending arrival (M3C-40). */
export function orderActive(list: Reservation[]): Reservation[] {
  const rank = (r: Reservation) => (r.status === 'checked_in' ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || Date.parse(a.arrival_at) - Date.parse(b.arrival_at));
}

export type AssignedSpace = { state: 'assigned'; space: ReservationSpace } | { state: 'assigning' };

/** The space line of a reservation: only a confirmed one has it, and it may still be assigning. */
export function assignedSpace(r: Pick<Reservation, 'status' | 'space'>): AssignedSpace | null {
  if (r.status !== 'confirmed') return null;
  return r.space ? { state: 'assigned', space: r.space } : { state: 'assigning' };
}

/** `?level=N2&space=E087` for both apps; the web appends `#lot-map`. */
export function spaceMapQuery(space: ReservationSpace): { level: string; space: string } {
  return { level: space.level.code, space: space.code };
}

/** Half-open `[starts_at, ends_at)`: the instants when a held space may be used. */
export function holdWindowOpen(r: Pick<Reservation, 'hold_window'>, now: number): boolean {
  return now >= Date.parse(r.hold_window.starts_at) && now < Date.parse(r.hold_window.ends_at);
}

export function blocksCreate(r: Pick<Reservation, 'status'>): boolean {
  return (ACTIVE_FOR_CREATE as readonly string[]).includes(r.status);
}
