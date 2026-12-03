'use client';

import { ISO_WEEKDAYS } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';

const ring = 'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

const selectClass =
  'h-10 min-w-0 max-w-full rounded-control border border-control-line bg-surface px-3 text-sm text-ink outline-none ' +
  'hover:border-ink-muted focus:border-2 focus:border-brand-navy focus:px-[11px] focus:shadow-[0_0_0_3px_var(--color-brand-sky-strong)]';

/** One labelled control of the filter row. */
export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-sm font-medium text-ink">{label}</span>
      {children}
    </div>
  );
}

/** The wrapping row under a section title. It wraps at 360 px, so the page never scrolls sideways. */
export function FilterRow({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex min-w-0 flex-wrap items-end gap-x-4 gap-y-3">{children}</div>;
}

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`h-9 rounded-full px-3 text-sm font-semibold outline-none ${ring} ${
        pressed ? 'bg-brand-navy text-brand-primary-contrast' : 'bg-surface-sunken text-brand-navy hover:bg-brand-sky'
      }`}
    >
      {children}
    </button>
  );
}

function toggle<V>(value: readonly V[], item: V): V[] {
  return value.includes(item) ? value.filter((v) => v !== item) : [...value, item];
}

/** Multi-select toggle chips in a labelled group. Pressed state is the value; none pressed means "no filter". */
export function MultiChips<V extends string | number>({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: V[];
  options: readonly { value: V; label: string }[];
  onChange: (v: V[]) => void;
  hint?: string;
}) {
  const hintId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div role="group" aria-label={label} aria-describedby={hint ? hintId : undefined} className="flex min-w-0 flex-col gap-1">
        <span aria-hidden="true" className="text-sm font-medium text-ink">{label}</span>
        <div className="flex flex-wrap gap-1">
          {options.map((option) => (
            <Chip key={String(option.value)} pressed={value.includes(option.value)} onClick={() => onChange(toggle(value, option.value))}>
              {option.label}
            </Chip>
          ))}
        </div>
      </div>
      {hint ? <p id={hintId} className="text-xs text-ink-muted">{hint}</p> : null}
    </div>
  );
}

/** The seven ISO weekdays (1 = Lun .. 7 = Dom), with the "none selected" hint. */
export function WeekdayChips({ value, onChange, label }: { value: number[]; onChange: (v: number[]) => void; label: string }) {
  const t = useTranslations('admin.reports');
  return (
    <MultiChips
      label={label}
      value={value}
      onChange={onChange}
      hint={t('filters.weekdaysHint')}
      options={ISO_WEEKDAYS.map((day) => ({ value: day, label: t(`weekday.${day}`) }))}
    />
  );
}

const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/** `Desde` 0..23 and `Hasta` 1..24. Options that would invert the window are disabled, so the pair is always valid. */
export function HourRange({ from, to, onChange }: { from: number; to: number; onChange: (from: number, to: number) => void }) {
  const t = useTranslations('admin.reports.filters');
  const fromId = useId();
  const toId = useId();
  return (
    <div role="group" aria-label={t('hours')} className="flex min-w-0 flex-wrap items-end gap-2">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={fromId} className="text-sm font-medium text-ink">{t('hourFrom')}</label>
        <select id={fromId} className={selectClass} value={from} onChange={(event) => onChange(Number(event.target.value), to)}>
          {Array.from({ length: 24 }, (_, hour) => (
            <option key={hour} value={hour} disabled={hour >= to}>{hourText(hour)}</option>
          ))}
        </select>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={toId} className="text-sm font-medium text-ink">{t('hourTo')}</label>
        <select id={toId} className={selectClass} value={to} onChange={(event) => onChange(from, Number(event.target.value))}>
          {Array.from({ length: 24 }, (_, index) => index + 1).map((hour) => (
            <option key={hour} value={hour} disabled={hour <= from}>{hourText(hour)}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/**
 * A native select with a visible label. A disabled option keeps its text and adds its hint, as the option's
 * `title` and as visible text, because an `<option>` cannot hold a separate screen-reader-only element.
 */
export function ChoiceSelect<V extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly { value: V; label: string; disabled?: boolean; hint?: string }[];
  onChange: (v: V) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">{label}</label>
      <select
        id={id}
        className={selectClass}
        value={String(value)}
        onChange={(event) => {
          const picked = options.find((option) => String(option.value) === event.target.value);
          if (picked) onChange(picked.value);
        }}
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)} disabled={option.disabled} title={option.disabled ? option.hint : undefined}>
            {option.disabled && option.hint ? `${option.label} (${option.hint})` : option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
