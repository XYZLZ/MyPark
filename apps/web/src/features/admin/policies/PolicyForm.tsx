'use client';

import { POLICY_BOUNDS, createPolicyRequestSchema, type CreatePolicyRequest, type PolicyVersion } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import type { Locale } from '@/i18n/routing';
import { applyApiError } from '@/lib/forms/apply-api-error';
import type { Translator } from '@/lib/i18n/translate-error';
import { createPolicy } from '../api';
import { adminKeys } from '../keys';
import { lotLocalToIso } from '../lot/lotTime';
import { EffectiveFromField } from '../tariffs/EffectiveFromField';
import { effectiveFromOf, fieldText, formatWhen, toNumber, useEffectiveFromText, useVersionSave, versionResolver, type ScheduleDraft } from '../tariffs/versionForm';

/** Phase 1 pins these two: they are shown, never edited, and sent as the version in force has them. */
const FIXED = ['max_active_per_user', 'slot_min'] as const;
const EDITABLE = [
  'max_reservable_pct',
  'booking_horizon_days',
  'arrival_grace_min',
  'early_arrival_min',
  'payment_timeout_min',
  'noshow_block_threshold',
  'noshow_window_days',
  'noshow_block_days',
] as const;
type Editable = (typeof EDITABLE)[number];
type Fixed = (typeof FIXED)[number];

type Draft = Record<Editable, string> & ScheduleDraft;
type Body = Omit<CreatePolicyRequest, 'reason'>;

function toDraft(version: PolicyVersion): Draft {
  const draft: Record<string, string | boolean> = { schedule: false, effective_from: '' };
  for (const name of EDITABLE) draft[name] = String(version[name]);
  return draft as Draft;
}

/** The pinned values come from the version in force, so the request is whole without the admin touching them. */
const toBody =
  (current: PolicyVersion) =>
  (draft: Draft): Record<string, unknown> => {
    const body: Record<string, unknown> = {};
    for (const name of EDITABLE) body[name] = toNumber(draft[name]);
    for (const name of FIXED) body[name] = current[name];
    body.effective_from = effectiveFromOf(draft);
    return body;
  };

/** The policy form (M4-18): the same version flow as the tariff. Window fields move in steps of 5 minutes. */
export function PolicyForm({ current }: { current: PolicyVersion }) {
  const t = useTranslations('admin.policies');
  const tv = useTranslations('admin.versions');
  const tr: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const effectiveText = useEffectiveFromText();
  const form = useForm<Draft, unknown, Body>({
    resolver: versionResolver<Draft, Body>(createPolicyRequestSchema, toBody(current)),
    defaultValues: toDraft(current),
  });
  const { errors } = form.formState;
  const draft = form.watch();

  const save = useVersionSave<Body, PolicyVersion>({
    save: createPolicy,
    queryKey: adminKeys.policies,
    savedMessage: t('form.saved'),
    applyError: (error) => applyApiError(form, error, tr),
    onSaved: () => form.reset({ ...form.getValues(), schedule: false, effective_from: '' }),
    dialog: { title: t('form.saveTitle'), consequence: t('form.saveConsequence'), confirm: t('form.saveConfirm') },
  });

  const bound = (rule: 'min' | 'max', value: string) => tv(`bound.${rule}`, { value });

  const input = (name: Editable) => {
    const bounds: { min: number; max: number; multipleOf?: number } = POLICY_BOUNDS[name];
    const text = errors[name]?.message;
    const error = text ? fieldText(tr, bound, text, String) : undefined;
    return (
      <Field.Root key={name} name={name} invalid={error !== undefined}>
        <Field.Label>{t(`fields.${name}`)}</Field.Label>
        <Field.Control>
          <input
            {...form.register(name)}
            type="number"
            inputMode="numeric"
            step={bounds.multipleOf ?? 1}
            min={bounds.min}
            max={bounds.max}
            className={inputClass}
          />
        </Field.Control>
        <Field.Error message={error} />
      </Field.Root>
    );
  };

  const fixed = (name: Fixed) => (
    <Field.Root key={name} name={name}>
      <Field.Label>{t(`fields.${name}`)}</Field.Label>
      <Field.Hint>{tv('fixed')}</Field.Hint>
      <Field.Control>
        <input readOnly value={current[name]} className={inputClass} />
      </Field.Control>
    </Field.Root>
  );

  const iso = draft.schedule ? lotLocalToIso(draft.effective_from) : null;
  const when = draft.schedule ? (iso ? tv('effectiveFrom.applyAt', { date: formatWhen(iso, locale) }) : null) : tv('effectiveFrom.applyNow');
  const serverError = errors.root?.serverError?.message;

  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 className="text-lg font-bold text-brand-navy">{t('form.title')}</h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('form.hint')}</p>
      {serverError ? <Banner tone="error">{serverError}</Banner> : null}
      <form
        noValidate
        onSubmit={form.handleSubmit((values) => {
          form.clearErrors('root.serverError');
          save.ask(values);
        })}
        className="max-w-2xl"
      >
        <div className="grid gap-x-4 sm:grid-cols-2">
          {EDITABLE.map(input)}
          {FIXED.map(fixed)}
        </div>
        <EffectiveFromField
          schedule={draft.schedule}
          onScheduleChange={(schedule) => {
            save.clearEffectiveError();
            form.setValue('schedule', schedule);
            form.clearErrors('effective_from');
          }}
          value={draft.effective_from}
          onChange={(value) => {
            save.clearEffectiveError();
            form.setValue('effective_from', value);
            form.clearErrors('effective_from');
          }}
          error={effectiveText(errors.effective_from?.message, save.effectiveError)}
          preview={when ? t('form.preview', { apply: when }) : undefined}
        />
        <Button type="submit">{t('form.save')}</Button>
      </form>
      {save.dialog}
    </section>
  );
}
