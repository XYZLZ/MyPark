import type { Weekday } from '@mypark/contracts';
import type { Locale } from '@/i18n/routing';

/**
 * Wall-clock time in Santo Domingo, whatever the machine's time zone (`10:47 a. m.`, `10:47 AM`).
 * An invalid time gives `''`, so a bad value never crashes a render.
 */
export function formatClock(at: string | number, locale: Locale): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Santo_Domingo',
  }).format(date);
}

/** The event log's time: `HH:mm:ss`, 24 hours, Santo Domingo, whatever the locale (mockup 5). Invalid gives `''`. */
export function formatLogTime(at: string, locale: Locale): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: 'America/Santo_Domingo',
  }).format(date);
}

/** Day of the week, day and month in Santo Domingo (`lun 1 dic`, `Mon, Dec 1`). Invalid gives `''`. */
export function formatDate(at: string | number, locale: Locale): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const text = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'America/Santo_Domingo',
  }).format(date);
  // es-DO prints `lun, 1 dic` (comma); the design wants `lun 1 dic`.
  return locale === 'es-DO' ? text.replace(',', '').replace(/\./g, '') : text;
}

/**
 * A clock time for copy that reads "at {time}" / "until {time}". Spanish needs the article to agree
 * with the hour, so es-DO returns `la 1:00 p. m.` for 1:xx and 13:xx and `las 3:00 p. m.` for the
 * rest (including 12 and 0); English returns the plain time. Copy must not hardcode "las".
 */
export function formatClockAt(at: string | number, locale: Locale): string {
  const clock = formatClock(at, locale);
  if (clock === '' || locale !== 'es-DO') return clock;
  const hour = Number(
    new Intl.DateTimeFormat('en', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Santo_Domingo' }).format(new Date(at)),
  );
  return `${hour % 12 === 1 ? 'la' : 'las'} ${clock}`;
}

/** Day and month without the weekday, in Santo Domingo (`18 nov`, `Nov 18`). Invalid gives `''`. */
export function formatDayMonth(at: string | number, locale: Locale): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const text = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'America/Santo_Domingo' }).format(date);
  return locale === 'es-DO' ? text.replace(/\./g, '') : text;
}

const WEEKDAY_KEYS: Record<string, Weekday> = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };

/** The day of the week in Santo Domingo, as the `weekly` opening hours key it. */
export function weekdayKey(at: string | number): Weekday | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return WEEKDAY_KEYS[new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'America/Santo_Domingo' }).format(date)] ?? null;
}

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** How long ago `at` was (`hace 2 horas`, `2 hours ago`), in the largest whole unit, down to minutes. Invalid gives `''`. */
export function formatRelative(at: string | number, locale: Locale, now: number = Date.now()): string {
  const time = new Date(at).getTime();
  if (Number.isNaN(time)) return '';
  const elapsed = now - time;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(elapsed) >= size) return format.format(-Math.trunc(elapsed / size), unit);
  }
  return format.format(0, 'minute');
}
