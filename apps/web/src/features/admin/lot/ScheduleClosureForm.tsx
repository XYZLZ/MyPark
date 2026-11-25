'use client';

import type { ApiError, ScheduleClosureResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Field, inputClass } from '@/components/ui/Field';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { scheduleClosure } from '../api';
import { adminKeys } from '../keys';
import { lotLocalToIso } from './lotTime';

/** What the admin typed, kept until the reason is confirmed. The "now" instant is read at confirm, not here. */
type Draft = { startsNow: boolean; start: string; end: string };

type FieldMessages = { start?: string; end?: string };

/** "Programar cierre" (M4-38): a start (now by default) and an optional end, both in the lot time zone. */
export function ScheduleClosureForm() {
  const t = useTranslations('admin.lot.closures.schedule');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [startsNow, setStartsNow] = useState(true);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldMessages>({});
  const [formError, setFormError] = useState<ApiError | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const mutation = useMutation<ScheduleClosureResult, ApiError, { draft: Draft; reason: string }>({
    // An untouched start means "now": the instant is taken here, so the time spent in the reason dialog cannot push it past the server's grace.
    mutationFn: ({ draft: d, reason }) => {
      const starts_at = d.startsNow ? new Date().toISOString() : lotLocalToIso(d.start)!;
      const ends_at = d.end === '' ? undefined : lotLocalToIso(d.end)!;
      return scheduleClosure({ starts_at, ...(ends_at ? { ends_at } : {}), reason });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.lot });
      void queryClient.invalidateQueries({ queryKey: adminKeys.closuresAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.reservationsAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
      setDraft(null);
      setStartsNow(true);
      setStart('');
      setEnd('');
      toast.show({ id: 'closure-scheduled', message: t('cancelled', { count: result.cancelled_confirmed + result.cancelled_pending }) });
    },
    onError: (error) => {
      // A missing reason stays in the dialog; anything else belongs to the dates, so the dialog gives way to the form.
      if (error.code === 'admin.reason_required') return;
      setDraft(null);
      const field = error.code === 'lot.closure_invalid' ? error.details.field : undefined;
      const message = translateError(tr, error);
      if (field === 'starts_at' && !startsNow) setFieldErrors({ start: message });
      else if (field === 'ends_at') setFieldErrors({ end: message });
      else setFormError(error);
    },
  });

  function validate(): Draft | null {
    const messages: FieldMessages = {};
    const startIso = startsNow ? null : lotLocalToIso(start);
    if (!startsNow && startIso === null) messages.start = t('startRequired');
    if (end !== '') {
      const endIso = lotLocalToIso(end);
      const from = startsNow ? Date.now() : startIso ? Date.parse(startIso) : null;
      if (endIso === null) messages.end = t('endInvalid');
      else if (from !== null && Date.parse(endIso) <= from) messages.end = t('endBeforeStart');
    }
    setFieldErrors(messages);
    return messages.start || messages.end ? null : { startsNow, start, end };
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    mutation.reset();
    const next = validate();
    if (next) setDraft(next);
  }

  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h3 className="mb-1 text-base font-bold text-brand-navy">{t('title')}</h3>
      <p className="mb-3 text-sm text-ink-muted">{t('hint')}</p>
      {formError ? <Banner tone="error">{translateError(tr, formError)}</Banner> : null}
      <form noValidate onSubmit={onSubmit}>
        <Checkbox label={t('startsNow')} checked={startsNow} onChange={(event) => setStartsNow(event.target.checked)} />
        {startsNow ? null : (
          <Field.Root name="starts_at" invalid={fieldErrors.start !== undefined}>
            <Field.Label>{t('starts')}</Field.Label>
            <Field.Control>
              <input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} className={inputClass} />
            </Field.Control>
            <Field.Error message={fieldErrors.start} />
          </Field.Root>
        )}
        <Field.Root name="ends_at" invalid={fieldErrors.end !== undefined}>
          <Field.Label>{t('ends')}</Field.Label>
          <Field.Control>
            <input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} className={inputClass} />
          </Field.Control>
          <Field.Error message={fieldErrors.end} />
        </Field.Root>
        <Button type="submit">{t('submit')}</Button>
      </form>
      {draft ? (
        <ReasonDialog
          title={t('dialogTitle')}
          consequence={t('consequence')}
          confirmLabel={t('confirm')}
          onConfirm={(reason) => mutation.mutate({ draft, reason })}
          onClose={() => {
            mutation.reset();
            setDraft(null);
          }}
          pending={mutation.isPending}
          error={mutation.error?.code === 'admin.reason_required' ? mutation.error : null}
        />
      ) : null}
    </section>
  );
}
