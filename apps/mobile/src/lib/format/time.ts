import type { AppLanguage } from '@/lib/i18n';

/**
 * Wall-clock time in Santo Domingo, whatever the phone's time zone (`10:47 a. m.`, `10:47 AM`).
 * An invalid time gives `''`, so a bad value never crashes a render.
 */
export function formatClock(at: string | number, language: AppLanguage): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit', timeZone: 'America/Santo_Domingo' }).format(date);
}

/** Day of the week, day and month in Santo Domingo (`lun 1 dic`, `Mon, Dec 1`). An invalid time gives `''`. */
export function formatDate(at: string | number, language: AppLanguage): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const text = new Intl.DateTimeFormat(language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'America/Santo_Domingo',
  }).format(date);
  // es-DO prints `lun, 1 dic.` (comma, dotted month); the design wants `lun 1 dic`.
  return language === 'es-DO' ? text.replace(',', '').replace(/\./g, '') : text;
}

/**
 * A clock time for copy that reads "at {time}" / "until {time}". Spanish needs the article to agree with the hour,
 * so es-DO returns `la 1:00 p. m.` for 1:xx and 13:xx and `las 3:00 p. m.` for the rest (including 12 and 0);
 * English returns the plain time. Copy must not hardcode "las".
 */
export function formatClockAt(at: string | number, language: AppLanguage): string {
  const clock = formatClock(at, language);
  if (clock === '' || language !== 'es-DO') return clock;
  const hour = Number(
    new Intl.DateTimeFormat('en', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Santo_Domingo' }).format(new Date(at)),
  );
  return `${hour % 12 === 1 ? 'la' : 'las'} ${clock}`;
}
