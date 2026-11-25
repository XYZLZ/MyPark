/** The lot's offset: America/Santo_Domingo is UTC-4 all year (no daylight saving time). */
const LOT_OFFSET = '-04:00';
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** A `datetime-local` value (`2026-12-05T10:00`, read in the lot's time zone) as an RFC 3339 instant. `null` when it is not complete. */
export function lotLocalToIso(local: string): string | null {
  if (!LOCAL.test(local)) return null;
  const iso = `${local}:00${LOT_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
