'use client';

import { useTranslations } from 'next-intl';
import { Field, inputClass } from '@/components/ui/Field';

type Props = {
  schedule: boolean;
  onScheduleChange: (schedule: boolean) => void;
  /** A `datetime-local` value, read in the lot time zone (America/Santo_Domingo). */
  value: string;
  onChange: (value: string) => void;
  error?: string;
  /** The "Aplicará desde …" line. */
  preview?: string;
};

/** "Ahora" (the default) or "Programar" with a date and time, for the tariff and policy forms (M4-17). */
export function EffectiveFromField({ schedule, onScheduleChange, value, onChange, error, preview }: Props) {
  const t = useTranslations('admin.versions.effectiveFrom');
  const radio = (checked: boolean, label: string, next: boolean) => (
    <label className="flex min-h-11 items-center gap-3 text-ink">
      <input
        type="radio"
        name="effective_from_mode"
        checked={checked}
        onChange={() => onScheduleChange(next)}
        className="size-5 shrink-0 accent-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy"
      />
      <span>{label}</span>
    </label>
  );

  return (
    <fieldset className="mb-4">
      <legend className="mb-1 text-sm font-medium text-ink">{t('legend')}</legend>
      <div className="flex flex-wrap gap-x-6">
        {radio(!schedule, t('now'), false)}
        {radio(schedule, t('schedule'), true)}
      </div>
      {schedule ? (
        <Field.Root name="effective_from" invalid={error !== undefined}>
          <Field.Label>{t('date')}</Field.Label>
          <Field.Control>
            <input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} className={inputClass} />
          </Field.Control>
          <Field.Error message={error} />
        </Field.Root>
      ) : null}
      {preview ? <p className="text-sm text-ink-muted">{preview}</p> : null}
    </fieldset>
  );
}
