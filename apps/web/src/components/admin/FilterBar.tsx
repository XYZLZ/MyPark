'use client';

import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { inputClass } from '@/components/ui/Field';
import { usePathname, useRouter } from '@/i18n/navigation';

export type FilterField<K extends string = string> = {
  name: K;
  label: string;
  kind: 'select' | 'text' | 'date';
  /** For a select: the choices after the leading "all". */
  options?: ReadonlyArray<{ value: string; label: string }>;
};

/** The filter values of a list, read from the URL. Empty or missing values are left out. */
export function filtersFromSearchParams<K extends string>(
  params: URLSearchParams,
  names: readonly K[],
): Partial<Record<K, string>> {
  const value: Partial<Record<K, string>> = {};
  for (const name of names) {
    const found = params.get(name);
    if (found) value[name] = found;
  }
  return value;
}

/** Text filters wait for a pause, Enter or blur: each applied q/plate is an audited, rate-limited list request (M4-34). */
export const TEXT_FILTER_DEBOUNCE_MS = 400;

function TextFilter({ id, type, value, onCommit }: { id: string; type: string; value: string; onCommit: (next: string) => void }) {
  const [draft, setDraft] = useState(value);
  // A value that changed from outside (back button, reset) replaces the draft.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => onCommit(draft), TEXT_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, value, onCommit]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      id={id}
      type={type}
      className={inputClass}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

type Props<F extends Record<string, string | undefined>> = {
  fields: ReadonlyArray<FilterField<Extract<keyof F, string>>>;
  value: F;
  onChange: (next: F) => void;
  /** Returns true for a typed value that must go nowhere: no URL write and no `onChange`. */
  reject?: (name: string, raw: string) => boolean;
};

/**
 * Filters kept in the URL (§9.2): a change writes the new values with `router.replace`, drops `cursor`
 * so the list starts again from its first page, and tells the parent.
 */
export function FilterBar<F extends Record<string, string | undefined>>({ fields, value, onChange, reject }: Props<F>) {
  const t = useTranslations('admin.common');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const baseId = useId();

  function change(name: string, raw: string) {
    if (reject?.(name, raw)) return;
    const params = new URLSearchParams(searchParams.toString());
    if (raw === '') params.delete(name);
    else params.set(name, raw);
    params.delete('cursor');
    const query = params.toString();
    router.replace(query === '' ? pathname : `${pathname}?${query}`);
    const next = { ...value } as Record<string, string | undefined>;
    if (raw === '') delete next[name];
    else next[name] = raw;
    onChange(next as F);
  }

  return (
    <form role="search" aria-label={t('filters')} onSubmit={(event) => event.preventDefault()} className="mb-4 flex flex-wrap items-end gap-3">
      {fields.map((field) => {
        const id = `${baseId}-${field.name}`;
        const current = value[field.name] ?? '';
        return (
          <div key={field.name} className="flex flex-col gap-1.5">
            <label htmlFor={id} className="text-sm font-medium text-ink">
              {field.label}
            </label>
            {field.kind === 'select' ? (
              <select id={id} className={inputClass} value={current} onChange={(event) => change(field.name, event.target.value)}>
                <option value="">{t('all')}</option>
                {field.options?.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : field.kind === 'date' ? (
              <input id={id} type="date" className={inputClass} value={current} onChange={(event) => change(field.name, event.target.value)} />
            ) : (
              <TextFilter id={id} type="search" value={current} onCommit={(next) => change(field.name, next)} />
            )}
          </div>
        );
      })}
    </form>
  );
}
