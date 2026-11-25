'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { WEEKDAYS, updateLotRequestSchema, type AdminLot, type ApiError, type UpdateLotRequest, type Weekday } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Controller, useForm, type FieldErrors, type Resolver } from 'react-hook-form';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import { translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { updateLot } from '../api';
import { adminKeys } from '../keys';
import { HoursEditor, type DayErrors } from './HoursEditor';

type Values = Omit<UpdateLotRequest, 'reason'>;

const baseResolver = zodResolver(updateLotRequestSchema);
/** The reason is asked in the dialog, once the form is valid: the contract schema validates the rest with a stand-in reason. */
const resolver: Resolver<Values> = (values, context, options) =>
  baseResolver({ ...values, reason: 'reason' }, context, options as never) as never;

const toValues = (lot: AdminLot): Values => ({
  name: lot.name,
  address: lot.address,
  latitude: lot.latitude,
  longitude: lot.longitude,
  opening_hours: lot.opening_hours,
});

const asNumber = (raw: unknown) => (raw === '' || raw === null || raw === undefined ? null : Number(raw));

/** The messages of a day: on `open`, on `close`, or on the day itself (a union failure). */
function dayErrors(errors: FieldErrors<Values>, day: Weekday, tr: Translator): DayErrors | undefined {
  const entry = errors.opening_hours?.weekly?.[day] as { message?: string; open?: { message?: string }; close?: { message?: string } } | undefined;
  if (!entry) return undefined;
  const translate = (message?: string) => (message ? translateFieldMessage(tr, message) : undefined);
  return { open: translate(entry.open?.message), close: translate(entry.close?.message), day: translate(entry.message) };
}

/** Lot name, address, coordinates and opening hours (§6.1). "Guardar" asks for a reason first (M4-7). */
export function LotForm({ lot }: { lot: AdminLot }) {
  const t = useTranslations('admin.lot.form');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<Values | null>(null);
  const form = useForm<Values, unknown, Values>({ resolver, defaultValues: toValues(lot) });
  const { errors } = form.formState;

  const mutation = useMutation<AdminLot, ApiError, { values: Values; reason: string }>({
    mutationFn: ({ values, reason }) => updateLot({ ...values, reason }),
    onSuccess: (saved) => {
      queryClient.setQueryData(adminKeys.lot, saved);
      form.reset(toValues(saved));
      setPending(null);
      toast.show({ id: 'lot-saved', message: t('saved') });
    },
  });

  const message = (name: 'name' | 'address' | 'latitude' | 'longitude') => {
    const text = errors[name]?.message;
    return text ? translateFieldMessage(tr, text) : undefined;
  };
  const weeklyErrors = Object.fromEntries(WEEKDAYS.map((day) => [day, dayErrors(errors, day, tr)])) as Partial<Record<Weekday, DayErrors>>;

  const text = (name: 'name' | 'address', label: string) => (
    <Field.Root name={name} invalid={message(name) !== undefined}>
      <Field.Label>{label}</Field.Label>
      <Field.Control>
        <input {...form.register(name)} className={inputClass} />
      </Field.Control>
      <Field.Error message={message(name)} />
    </Field.Root>
  );
  const coordinate = (name: 'latitude' | 'longitude', label: string) => (
    <Field.Root name={name} invalid={message(name) !== undefined}>
      <Field.Label>{label}</Field.Label>
      <Field.Control>
        <input {...form.register(name, { setValueAs: asNumber })} type="number" step="any" inputMode="decimal" className={inputClass} />
      </Field.Control>
      <Field.Error message={message(name)} />
    </Field.Root>
  );

  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 className="mb-3 text-lg font-bold text-brand-navy">{t('title')}</h2>
      <form noValidate onSubmit={form.handleSubmit((values) => setPending(values))}>
        {text('name', t('name'))}
        {text('address', t('address'))}
        <div className="grid gap-x-4 sm:grid-cols-2">
          {coordinate('latitude', t('latitude'))}
          {coordinate('longitude', t('longitude'))}
        </div>
        <Controller
          control={form.control}
          name="opening_hours"
          render={({ field }) => <HoursEditor value={field.value} onChange={field.onChange} errors={weeklyErrors} />}
        />
        <Button type="submit">{t('save')}</Button>
      </form>
      {pending ? (
        <ReasonDialog
          title={t('saveTitle')}
          consequence={t('saveConsequence')}
          confirmLabel={t('saveConfirm')}
          onConfirm={(reason) => mutation.mutate({ values: pending, reason })}
          onClose={() => {
            mutation.reset();
            setPending(null);
          }}
          pending={mutation.isPending}
          error={mutation.error}
        />
      ) : null}
    </section>
  );
}
