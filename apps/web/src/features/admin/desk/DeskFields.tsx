'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, DESK_DELIVERIES, deskTicketRequestSchema, parseFieldErrors, type DeskDelivery } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { z } from 'zod';
import { Field, inputClass } from '@/components/ui/Field';
import { translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';

export type DeskValues = { place_id: string; plate: string; delivery: DeskDelivery; email: string; reason: string };
export type DeskFieldName = 'place_id' | 'plate' | 'email' | 'reason';
// The request schema's own field rules, so the form and the server agree on a plate, an email and a reason.
const { plate: plateField, email: optionalEmailField, reason: reasonField } = deskTicketRequestSchema.shape;
const emailField = optionalEmailField.unwrap();
const FIELDS: readonly DeskFieldName[] = ['place_id', 'plate', 'email', 'reason'];

/** One schema for both forms: the place counts only when sending, the email only when the code goes by email. */
function deskSchema(withPlace: boolean) {
  return z
    .object({
      place_id: z.string(),
      plate: plateField,
      delivery: z.enum(DESK_DELIVERIES),
      email: z.string(),
      reason: reasonField,
    })
    .superRefine((values, ctx) => {
      if (withPlace && values.place_id === '') ctx.addIssue({ code: 'custom', path: ['place_id'], message: 'required' });
      if (values.delivery !== 'email') return;
      const parsed = emailField.safeParse(values.email);
      if (!parsed.success) ctx.addIssue({ code: 'custom', path: ['email'], message: parsed.error.issues[0]?.message ?? 'email' });
    });
}

/** The server answer as one message per field (`rule`, `rule:param` or `errors:<code>`) and a leftover for the banner. */
function serverMessages(error: ApiError | null): { fields: Partial<Record<DeskFieldName, string>>; banner: ApiError | null } {
  if (!error) return { fields: {}, banner: null };
  if (error.code === 'admin.reason_required') return { fields: { reason: 'errors:admin.reason_required' }, banner: null };
  if (error.code !== 'validation.failed') return { fields: {}, banner: error };
  const fields: Partial<Record<DeskFieldName, string>> = {};
  let leftover = false;
  const found = parseFieldErrors(error.details);
  for (const { field, rule, param } of found) {
    if ((FIELDS as readonly string[]).includes(field)) fields[field as DeskFieldName] = param ? `${rule}:${param}` : rule;
    else leftover = true;
  }
  return { fields, banner: leftover || found.length === 0 ? error : null };
}

export function useDeskForm({ withPlace, plate, error }: { withPlace: boolean; plate: string; error: ApiError | null }) {
  const tr: Translator = useTranslations();
  const form = useForm<DeskValues, unknown, DeskValues>({
    resolver: zodResolver(deskSchema(withPlace)) as never,
    defaultValues: { place_id: '', plate, delivery: 'email', email: '', reason: '' },
  });
  const server = useMemo(() => serverMessages(error), [error]);
  const message = (name: DeskFieldName): string | undefined => {
    const raw = form.formState.errors[name]?.message;
    const key = typeof raw === 'string' ? raw : server.fields[name];
    return key ? translateFieldMessage(tr, key) : undefined;
  };
  return { form, message, banner: server.banner };
}

/** What both desk endpoints take besides the place: the email goes only with delivery `email` (F20). */
export function commonBody(values: Omit<DeskValues, 'place_id'>, locale: 'es-DO' | 'en') {
  return {
    plate: values.plate.trim(),
    delivery: values.delivery,
    locale,
    reason: values.reason.trim(),
    ...(values.delivery === 'email' ? { email: values.email.trim() } : {}),
  };
}

type Props = {
  form: UseFormReturn<DeskValues, unknown, DeskValues>;
  message: (name: DeskFieldName) => string | undefined;
  /** Rendered between the form's first field and the plate, for the place select of the send form. */
  before?: ReactNode;
};

/** Plate, delivery, email (only for email) and reason: the part both desk forms share. */
export function DeskFields({ form, message, before }: Props) {
  const t = useTranslations('admin.desk.form');
  const tCommon = useTranslations('admin.common');
  const delivery = useWatch({ control: form.control, name: 'delivery' });
  return (
    <>
      {before}
      <Field.Root name="plate" invalid={message('plate') !== undefined}>
        <Field.Label>{t('plate')}</Field.Label>
        <Field.Control>
          <input
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className={inputClass}
            {...form.register('plate')}
          />
        </Field.Control>
        <Field.Error message={message('plate')} />
      </Field.Root>
      <fieldset className="mb-4 min-w-0">
        <legend className="mb-1 text-sm font-medium text-ink">{t('delivery')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {DESK_DELIVERIES.map((value) => (
            <label key={value} className="inline-flex min-h-11 items-center gap-2 text-ink">
              <input type="radio" value={value} {...form.register('delivery')} className="size-5 accent-(--color-brand-navy)" />
              {value === 'email' ? t('byEmail') : t('print')}
            </label>
          ))}
        </div>
      </fieldset>
      {delivery === 'email' ? (
        <Field.Root name="email" invalid={message('email') !== undefined}>
          <Field.Label>{t('email')}</Field.Label>
          <Field.Hint>{t('emailHint')}</Field.Hint>
          <Field.Control>
            <input type="email" autoComplete="off" spellCheck={false} className={inputClass} {...form.register('email')} />
          </Field.Control>
          <Field.Error message={message('email')} />
        </Field.Root>
      ) : null}
      <Field.Root name="reason" invalid={message('reason') !== undefined}>
        <Field.Label>{tCommon('reasonLabel')}</Field.Label>
        <Field.Hint>{tCommon('reasonHint')}</Field.Hint>
        <Field.Control>
          <textarea rows={3} maxLength={500} className={`${inputClass} h-auto py-3`} {...form.register('reason')} />
        </Field.Control>
        <Field.Error message={message('reason')} />
      </Field.Root>
    </>
  );
}
