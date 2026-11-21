import { arrivalOptions, dayChips, lotDayKey, lotInstant, LOT_TIME_ZONE, toArrivalIso } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { AppLanguage } from '@/lib/i18n';

import { DateChips } from '../components/DateChips';
import { TimeStepper } from '../components/TimeStepper';

/** Lot-local hour and minute of an instant: read from the lot-zone ISO string, never the machine zone. */
function lotParts(at: number): { hour: number; minute: number } {
  const iso = toArrivalIso(at);
  return { hour: Number(iso.slice(11, 13)), minute: Number(iso.slice(14, 16)) };
}

/** The hour as digits and its period, in lot time (`11` and `a. m.`; the period is the stepper's caption). */
function hourParts(day: string, hour: number, language: AppLanguage): { digits: string; period: string } {
  const parts = new Intl.DateTimeFormat(language, { hour: 'numeric', timeZone: LOT_TIME_ZONE }).formatToParts(lotInstant(day, hour, 0));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { digits: get('hour'), period: get('dayPeriod') };
}

const minuteText = (minute: number) => `:${String(minute).padStart(2, '0')}`;

/**
 * Day chips and two steppers (hour, minutes) in 5-minute steps, in Santo Domingo time (M3C-18).
 * `now` bounds the options; `value` is the picked instant and `onChange` receives the new one.
 */
export function ArrivalPicker({ now, value, onChange }: { now: number; value: number; onChange: (at: number) => void }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;

  const day = lotDayKey(value);
  const { hour, minute } = lotParts(value);
  const options = arrivalOptions(day, now);
  const minutes = options.find((o) => o.hour === hour)?.minutes ?? [minute];

  // A day change keeps the time when the new day allows it, otherwise it moves to that day's first allowed time.
  function pickDay(next: string) {
    const nextOptions = arrivalOptions(next, now);
    const same = nextOptions.find((o) => o.hour === hour && o.minutes.includes(minute));
    const target = same ?? nextOptions[0];
    if (target) onChange(lotInstant(next, target.hour, same ? minute : target.minutes[0]!));
  }

  function pickHour(nextHour: number) {
    const allowed = options.find((o) => o.hour === nextHour)?.minutes ?? [];
    onChange(lotInstant(day, nextHour, allowed.includes(minute) ? minute : (allowed[0] ?? 0)));
  }

  return (
    <View className="gap-4">
      <View className="gap-2">
        <AppText weight="medium">{t('reserve.date.label')}</AppText>
        <DateChips days={dayChips(now)} value={day} onChange={pickDay} now={now} />
      </View>
      <View className="gap-2">
        <AppText weight="medium">{t('reserve.time.label')}</AppText>
        <View className="flex-row gap-3">
          <TimeStepper
            label={`${t('reserve.time.hour')} (${hourParts(day, hour, language).period})`}
            values={options.map((o) => o.hour)}
            value={hour}
            onChange={pickHour}
            format={(h) => hourParts(day, h, language).digits}
            decrementLabel={t('reserve.time.hourLess')}
            incrementLabel={t('reserve.time.hourMore')}
          />
          <TimeStepper
            label={t('reserve.time.minute')}
            values={minutes}
            value={minute}
            onChange={(m) => onChange(lotInstant(day, hour, m))}
            format={minuteText}
            decrementLabel={t('reserve.time.minuteLess')}
            incrementLabel={t('reserve.time.minuteMore')}
          />
        </View>
        <AppText variant="caption">{t('reserve.time.hint')}</AppText>
      </View>
    </View>
  );
}
