'use client';

import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { usePathname, useRouter } from '@/i18n/navigation';
import { isDay, presetRange, rangeToSearch, validateCustom, type RangeProblem, type ReportPreset, type ReportRange } from './range';

const RANGE_PARAMS = ['range', 'from', 'to'];
const PRESETS = ['today', '7d', '8w', 'custom'] as const satisfies readonly ReportPreset[];

/** Hoy / 7 días / 8 semanas / Personalizado. A preset writes the URL at once; a custom range only on Aplicar. */
export function RangePicker({ value, today }: { value: ReportRange; today: string }) {
  const t = useTranslations('admin.reports.range');
  const router = useRouter();
  const pathname = usePathname();
  const baseId = useId();
  const [customOpen, setCustomOpen] = useState(value.preset === 'custom');
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const [problem, setProblem] = useState<RangeProblem | null>(null);
  const showCustom = customOpen || value.preset === 'custom';

  function go(range: ReportRange) {
    // Merge into the latest URL: the item filters (and anything else) outlive a range change.
    const next = new URLSearchParams(rangeToSearch(range));
    for (const [name, value] of new URLSearchParams(window.location.search)) {
      if (!RANGE_PARAMS.includes(name)) next.append(name, value);
    }
    router.replace(`${pathname}?${next.toString()}`);
  }

  function choose(preset: ReportPreset) {
    setProblem(null);
    if (preset === 'custom') {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    go(presetRange(preset, today));
  }

  function apply() {
    const found = validateCustom(from, to, today);
    setProblem(found);
    if (found === null) go({ preset: 'custom', from, to });
  }

  const active: ReportPreset = showCustom ? 'custom' : value.preset;
  const complete = isDay(from) && isDay(to);

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={t('label')} className="inline-flex flex-wrap gap-1 self-start rounded-full bg-surface-sunken p-1">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={active === preset}
            onClick={() => choose(preset)}
            className={`h-9 rounded-full px-4 text-sm font-semibold outline-none focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)] ${
              active === preset ? 'bg-brand-navy text-brand-primary-contrast' : 'text-brand-navy hover:bg-brand-sky'
            }`}
          >
            {t(preset)}
          </button>
        ))}
      </div>
      {showCustom ? (
        <form
          aria-label={t('custom')}
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${baseId}-from`} className="text-sm font-medium text-ink">{t('from')}</label>
            <input id={`${baseId}-from`} type="date" className={inputClass} value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${baseId}-to`} className="text-sm font-medium text-ink">{t('to')}</label>
            <input id={`${baseId}-to`} type="date" className={inputClass} value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
          <Button type="submit" disabled={!complete}>{t('apply')}</Button>
          {problem ? <p role="alert" className="basis-full text-sm text-danger">{t(problem)}</p> : null}
        </form>
      ) : null}
    </div>
  );
}
