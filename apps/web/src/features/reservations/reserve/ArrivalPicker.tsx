import { arrivalOptions, dayChips, lotDayKey, lotInstant, toArrivalIso, LOT_TIME_ZONE } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useId } from 'react';
import { inputClass } from '@/components/ui/Field';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';

const DAY_MS = 24 * 60 * 60_000;

/** Lot-local hour and minute of an instant: read from the lot-zone ISO string, never the machine zone. */
function lotParts(at: number): { hour: number; minute: number } {
  const iso = toArrivalIso(at);
  return { hour: Number(iso.slice(11, 13)), minute: Number(iso.slice(14, 16)) };
}

function hourLabel(day: string, hour: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZone: LOT_TIME_ZONE }).format(lotInstant(day, hour, 0));
}

/**
 * Day chips and two selects (hour, minutes) in 5-minute steps, in Santo Domingo time (M3C-18).
 * `now` bounds the options; `value` is the picked instant and `onChange` receives the new one.
 */
export function ArrivalPicker({ now, value, onChange }: { now: number; value: number; onChange(at: number): void }) {
  const t = useTranslations('reserve');
  const locale = useLocale() as Locale;
  const groupName = useId();
  const labelId = useId();
  const hourId = useId();
  const minuteId = useId();

  const day = lotDayKey(value);
  const { hour, minute } = lotParts(value);
  const options = arrivalOptions(day, now);
  const today = lotDayKey(now);
  const tomorrow = lotDayKey(now + DAY_MS);

  const at = (d: string, h: number, m: number) => lotInstant(d, h, m);
  const dayLabel = (d: string) => (d === today ? t('date.today') : d === tomorrow ? t('date.tomorrow') : formatDate(lotInstant(d, 12, 0), locale));

  function pickDay(next: string) {
    const nextOptions = arrivalOptions(next, now);
    const same = nextOptions.find((o) => o.hour === hour && o.minutes.includes(minute));
    const target = same ?? nextOptions[0];
    if (target) onChange(at(next, target.hour, same ? minute : target.minutes[0]!));
  }

  function pickHour(nextHour: number) {
    const minutes = options.find((o) => o.hour === nextHour)?.minutes ?? [];
    onChange(at(day, nextHour, minutes.includes(minute) ? minute : (minutes[0] ?? 0)));
  }

  const minutes = options.find((o) => o.hour === hour)?.minutes ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p id={labelId} className="text-sm font-medium text-ink">
          {t('date.label')}
        </p>
        <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-2">
          {dayChips(now).map((d) => (
            <label key={d} className="cursor-pointer">
              <input
                type="radio"
                name={groupName}
                checked={d === day}
                onChange={() => pickDay(d)}
                className="peer sr-only"
              />
              <span className="inline-flex h-11 items-center rounded-full border border-control-line bg-surface px-4 text-sm font-semibold text-ink peer-checked:border-brand-navy peer-checked:bg-brand-navy peer-checked:text-brand-primary-contrast peer-focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]">
                {dayLabel(d)}
              </span>
            </label>
          ))}
        </div>
      </div>

      <fieldset className="flex flex-wrap gap-x-3 gap-y-1.5">
        <legend className="mb-1.5 text-sm font-medium text-ink">{t('time.label')}</legend>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label htmlFor={hourId} className="text-sm font-medium text-ink">
            {t('time.hour')}
          </label>
          <select id={hourId} value={hour} onChange={(e) => pickHour(Number(e.target.value))} className={inputClass}>
            {options.map((o) => (
              <option key={o.hour} value={o.hour}>
                {hourLabel(day, o.hour, locale)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label htmlFor={minuteId} className="text-sm font-medium text-ink">
            {t('time.minute')}
          </label>
          <select id={minuteId} value={minute} onChange={(e) => onChange(at(day, hour, Number(e.target.value)))} className={inputClass}>
            {minutes.map((m) => (
              <option key={m} value={m}>
                {String(m).padStart(2, '0')}
              </option>
            ))}
          </select>
        </div>
      </fieldset>
    </div>
  );
}
