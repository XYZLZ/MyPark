'use client';

import { WEEKDAYS, type OpeningHours, type Weekday, type WeeklyHours } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Checkbox } from '@/components/ui/Checkbox';
import { inputClass } from '@/components/ui/Field';

/** Inline messages of one day, already translated. */
export type DayErrors = { open?: string; close?: string; day?: string };

type Props = {
  value: OpeningHours;
  onChange: (next: OpeningHours) => void;
  errors?: Partial<Record<Weekday, DayErrors>>;
};

const OPEN_DAY = { open: '08:00', close: '20:00' } as const;
const DEFAULT_WEEKLY: WeeklyHours = {
  mon: OPEN_DAY,
  tue: OPEN_DAY,
  wed: OPEN_DAY,
  thu: OPEN_DAY,
  fri: OPEN_DAY,
  sat: OPEN_DAY,
  sun: OPEN_DAY,
};

/** Opening hours, display only (M4-33): "24 horas", or per weekday closed or open and close times in the lot time zone. */
export function HoursEditor({ value, onChange, errors = {} }: Props) {
  const t = useTranslations('admin.lot.hours');
  // Switching "24 horas" on and off again keeps what the admin had typed.
  const [remembered, setRemembered] = useState<WeeklyHours>(DEFAULT_WEEKLY);
  const hintId = useId();
  const weekly = value.weekly;

  function setDay(day: Weekday, next: WeeklyHours[Weekday]) {
    onChange({ always_open: false, weekly: { ...(weekly ?? remembered), [day]: next } });
  }

  return (
    <fieldset className="mb-4 min-w-0 border-0 p-0" aria-describedby={hintId}>
      <legend className="mb-1 text-sm font-medium text-ink">{t('title')}</legend>
      <p id={hintId} className="mb-2 text-sm text-ink-muted">
        {t('hint')}
      </p>
      <Checkbox
        label={t('alwaysOpen')}
        checked={value.always_open}
        onChange={(event) => {
          if (event.target.checked) {
            if (weekly) setRemembered(weekly);
            onChange({ always_open: true });
          } else onChange({ always_open: false, weekly: remembered });
        }}
      />
      {!value.always_open && weekly ? (
        <ul className="mt-2 flex flex-col divide-y divide-hairline">
          {WEEKDAYS.map((day) => (
            <DayRow key={day} day={day} hours={weekly[day]} errors={errors[day]} onChange={(next) => setDay(day, next)} />
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}

function DayRow({
  day,
  hours,
  errors,
  onChange,
}: {
  day: Weekday;
  hours: WeeklyHours[Weekday];
  errors?: DayErrors;
  onChange: (next: WeeklyHours[Weekday]) => void;
}) {
  const t = useTranslations('admin.lot.hours');
  const errorId = useId();
  const name = t(`days.${day}`);
  const message = errors?.open ?? errors?.close ?? errors?.day;

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
      <span className="w-28 shrink-0 font-medium text-ink">{name}</span>
      <Checkbox
        aria-label={`${name}: ${t('closed')}`}
        label={t('closed')}
        checked={'closed' in hours}
        onChange={(event) => onChange(event.target.checked ? { closed: true } : { ...OPEN_DAY })}
      />
      {'closed' in hours ? null : (
        <>
          <TimeInput
            label={`${name}: ${t('opens')}`}
            visible={t('opens')}
            value={hours.open}
            invalid={Boolean(errors?.open ?? errors?.day)}
            describedBy={message ? errorId : undefined}
            onChange={(open) => onChange({ open, close: hours.close })}
          />
          <TimeInput
            label={`${name}: ${t('closes')}`}
            visible={t('closes')}
            value={hours.close}
            invalid={Boolean(errors?.close ?? errors?.day)}
            describedBy={message ? errorId : undefined}
            onChange={(close) => onChange({ open: hours.open, close })}
          />
        </>
      )}
      {message ? (
        <p id={errorId} className="basis-full text-sm font-medium text-danger">
          {message}
        </p>
      ) : null}
    </li>
  );
}

function TimeInput({
  label,
  visible,
  value,
  invalid,
  describedBy,
  onChange,
}: {
  label: string;
  visible: string;
  value: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-ink-muted">
      <span aria-hidden="true">{visible}</span>
      <input
        type="time"
        aria-label={label}
        value={value}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
        className={`${inputClass} w-36`}
      />
    </label>
  );
}
