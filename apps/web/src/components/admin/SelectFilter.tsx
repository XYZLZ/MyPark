'use client';

import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { inputClass } from '@/components/ui/Field';

type Props<V extends string> = {
  label: string;
  value: V | undefined;
  options: ReadonlyArray<{ value: V; label: string }>;
  onChange: (next: V | undefined) => void;
};

/** One labelled select that is a list's local filter (no URL write), with "Todos" first. */
export function SelectFilter<V extends string>({ label, value, options, onChange }: Props<V>) {
  const t = useTranslations('admin.common');
  const id = useId();
  return (
    <div className="mb-4 flex max-w-full flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <select
        id={id}
        className={inputClass}
        value={value ?? ''}
        onChange={(event) => onChange(options.find((option) => option.value === event.target.value)?.value)}
      >
        <option value="">{t('all')}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
