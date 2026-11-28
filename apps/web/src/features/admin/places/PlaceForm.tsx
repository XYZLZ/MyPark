'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, parseFieldErrors, reasonSchema, type OverflowPlace } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { useModalDialog } from '@/components/admin/useModalDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Field, inputClass } from '@/components/ui/Field';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { createPlace, retirePlace, updatePlace, type OverflowPlaceBody } from '../api';
import { adminKeys } from '../keys';
import { codePoints, hasUnsafeText, isValidMapsUrl } from './mapsUrl';

const text = (max: number) =>
  z
    .string({ error: 'required' })
    .trim()
    .min(1, { error: 'required' })
    .refine((value) => codePoints(value) <= max, { error: `max:${max}` })
    .refine((value) => !hasUnsafeText(value), { error: 'pattern' });

const DECIMAL = /^-?\d+(\.\d+)?$/;
/** An optional coordinate: empty, or a decimal inside `limit`. */
const coordinate = (limit: number) =>
  z
    .string({ error: 'required' })
    .trim()
    .refine((value) => value === '' || DECIMAL.test(value), { error: 'numeric' })
    .refine((value) => !DECIMAL.test(value) || Math.abs(Number(value)) <= limit, { error: 'range' });

const schema = z
  .strictObject({
    name: text(80),
    address: text(200),
    maps_url: z
      .string({ error: 'required' })
      .trim()
      .refine((value) => value === '' || isValidMapsUrl(value), { error: 'map_url' }),
    latitude: coordinate(90),
    longitude: coordinate(180),
    capacity: z
      .string({ error: 'required' })
      .trim()
      .min(1, { error: 'required' })
      .regex(/^\d+$/, { error: 'integer' })
      .refine((value) => !/^\d+$/.test(value) || (Number(value) >= 1 && Number(value) <= 10000), { error: 'range' }),
    active: z.boolean(),
    reason: reasonSchema,
  })
  // The server wants both coordinates or neither: the empty one is the one it names.
  .superRefine((values, ctx) => {
    if (values.latitude !== '' && values.longitude === '') ctx.addIssue({ code: 'custom', path: ['longitude'], message: 'required' });
    if (values.longitude !== '' && values.latitude === '') ctx.addIssue({ code: 'custom', path: ['latitude'], message: 'required' });
  });
type FormValues = z.input<typeof schema>;
type FieldName = 'name' | 'address' | 'maps_url' | 'latitude' | 'longitude' | 'capacity' | 'reason';
const FIELDS: readonly FieldName[] = ['name', 'address', 'maps_url', 'latitude', 'longitude', 'capacity', 'reason'];
type RangeField = 'latitude' | 'longitude' | 'capacity';
const isRangeField = (field: string): field is RangeField => field === 'latitude' || field === 'longitude' || field === 'capacity';

/** The server answer as one message per field (`rule`, `rule:param` or `errors:<code>`) and a leftover for the banner. */
function serverMessages(error: ApiError | null): { fields: Partial<Record<FieldName, string>>; banner: ApiError | null } {
  if (!error) return { fields: {}, banner: null };
  if (error.code === 'overflow_place.name_taken') return { fields: { name: `errors:${error.code}` }, banner: null };
  if (error.code === 'admin.reason_required') return { fields: { reason: 'errors:admin.reason_required' }, banner: null };
  if (error.code !== 'validation.failed') return { fields: {}, banner: error };
  const fields: Partial<Record<FieldName, string>> = {};
  let leftover = false;
  const found = parseFieldErrors(error.details);
  for (const { field, rule, param } of found) {
    if (!(FIELDS as readonly string[]).includes(field)) leftover = true;
    // The validation copy of min and max speaks of characters: a number has its own range message.
    else if (isRangeField(field) && (rule === 'min' || rule === 'max')) fields[field] = 'range';
    else fields[field as FieldName] = param ? `${rule}:${param}` : rule;
  }
  return { fields, banner: leftover || found.length === 0 ? error : null };
}

/** A refused write (retired meanwhile, not found) means the list changed under the admin: read it again. */
function useRefresh() {
  const queryClient = useQueryClient();
  return (error?: ApiError) => {
    if (error?.code === 'validation.failed') return;
    void queryClient.invalidateQueries({ queryKey: adminKeys.placesAll });
  };
}

function toBody(values: FormValues): OverflowPlaceBody {
  const maps = values.maps_url.trim();
  const lat = values.latitude.trim();
  const lng = values.longitude.trim();
  // PATCH replaces the whole place: an optional field left empty is not sent, which clears it.
  return {
    name: values.name.trim(),
    address: values.address.trim(),
    ...(maps === '' ? {} : { maps_url: maps }),
    ...(lat === '' || lng === '' ? {} : { latitude: Number(lat), longitude: Number(lng) }),
    capacity: Number(values.capacity),
    active: values.active,
    reason: values.reason.trim(),
  };
}

const initialValues = (place?: OverflowPlace): FormValues => ({
  name: place?.name ?? '',
  address: place?.address ?? '',
  maps_url: place?.maps_url ?? '',
  latitude: place?.latitude != null ? String(place.latitude) : '',
  longitude: place?.longitude != null ? String(place.longitude) : '',
  capacity: place ? String(place.capacity) : '',
  active: place?.active ?? true,
  reason: '',
});

type PlaceFormProps = {
  /** Absent when creating. */
  place?: OverflowPlace;
  onClose: () => void;
};

/** "Nuevo lugar alterno" (no `place`) or "Editar {name}". An edit sends every field: what it leaves empty is cleared. */
export function PlaceForm({ place, onClose }: PlaceFormProps) {
  const t = useTranslations('admin.places');
  const tCommon = useTranslations('admin.common');
  const tr: Translator = useTranslations();
  const refresh = useRefresh();
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, firstRef);

  const mutation = useMutation<OverflowPlace, ApiError, OverflowPlaceBody>({
    mutationFn: (body) => (place ? updatePlace(place.id, body) : createPlace(body)),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (error) => refresh(error),
  });

  const form = useForm<FormValues, unknown, FormValues>({
    resolver: zodResolver(schema) as never,
    defaultValues: initialValues(place),
  });
  const server = useMemo(() => serverMessages(mutation.error), [mutation.error]);
  const message = (name: FieldName): string | undefined => {
    const raw = form.formState.errors[name]?.message;
    const key = typeof raw === 'string' ? raw : server.fields[name];
    if (!key) return undefined;
    return key === 'range' && isRangeField(name) ? t(`form.range.${name}`) : translateFieldMessage(tr, key);
  };

  const { ref: nameRef, ...nameRegistration } = form.register('name');
  const mapsUrl = useWatch({ control: form.control, name: 'maps_url' });
  const clearingLink = place?.maps_url != null && mapsUrl.trim() === '';

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="mb-4 text-lg font-semibold">
        {place ? t('dialog.edit.title', { name: place.name }) : t('dialog.create.title')}
      </h2>
      <form noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(toBody(values)))}>
        <Field.Root name="name" invalid={message('name') !== undefined}>
          <Field.Label>{t('form.name')}</Field.Label>
          <Field.Control>
            <input
              type="text"
              autoComplete="off"
              className={inputClass}
              {...nameRegistration}
              ref={(node) => {
                nameRef(node);
                firstRef.current = node;
              }}
            />
          </Field.Control>
          <Field.Error message={message('name')} />
        </Field.Root>
        <Field.Root name="address" invalid={message('address') !== undefined}>
          <Field.Label>{t('form.address')}</Field.Label>
          <Field.Control>
            <input type="text" autoComplete="off" className={inputClass} {...form.register('address')} />
          </Field.Control>
          <Field.Error message={message('address')} />
        </Field.Root>
        <Field.Root name="maps_url" invalid={message('maps_url') !== undefined}>
          <Field.Label>{t('form.mapsUrl')}</Field.Label>
          <Field.Hint>{clearingLink ? t('form.mapsUrlClearing') : t('form.mapsUrlHint')}</Field.Hint>
          <Field.Control>
            <input type="text" inputMode="url" autoComplete="off" spellCheck={false} className={inputClass} {...form.register('maps_url')} />
          </Field.Control>
          <Field.Error message={message('maps_url')} />
        </Field.Root>
        <p className="mb-2 text-sm text-ink-muted">{t('form.coordinatesHint')}</p>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field.Root name="latitude" invalid={message('latitude') !== undefined}>
            <Field.Label>{t('form.latitude')}</Field.Label>
            <Field.Control>
              <input type="text" inputMode="decimal" autoComplete="off" className={inputClass} {...form.register('latitude')} />
            </Field.Control>
            <Field.Error message={message('latitude')} />
          </Field.Root>
          <Field.Root name="longitude" invalid={message('longitude') !== undefined}>
            <Field.Label>{t('form.longitude')}</Field.Label>
            <Field.Control>
              <input type="text" inputMode="decimal" autoComplete="off" className={inputClass} {...form.register('longitude')} />
            </Field.Control>
            <Field.Error message={message('longitude')} />
          </Field.Root>
        </div>
        <Field.Root name="capacity" invalid={message('capacity') !== undefined}>
          <Field.Label>{t('form.capacity')}</Field.Label>
          <Field.Hint>{t('form.capacityHint')}</Field.Hint>
          <Field.Control>
            <input type="text" inputMode="numeric" autoComplete="off" className={inputClass} {...form.register('capacity')} />
          </Field.Control>
          <Field.Error message={message('capacity')} />
        </Field.Root>
        <div className="mb-2">
          <Checkbox label={t('form.active')} {...form.register('active')} />
        </div>
        <Field.Root name="reason" invalid={message('reason') !== undefined}>
          <Field.Label>{tCommon('reasonLabel')}</Field.Label>
          <Field.Hint>{tCommon('reasonHint')}</Field.Hint>
          <Field.Control>
            <textarea rows={3} maxLength={500} className={`${inputClass} h-auto py-3`} {...form.register('reason')} />
          </Field.Control>
          <Field.Error message={message('reason')} />
        </Field.Root>
        {server.banner ? <Banner tone="error">{translateError(tr, server.banner)}</Banner> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button type="submit" loading={mutation.isPending} loadingLabel={tCommon('working')}>
            {place ? t('dialog.edit.confirm') : t('dialog.create.confirm')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

type RetireProps = { place: OverflowPlace; onRetired: () => void; onClose: () => void };

/** Retires a place: it is no longer offered and becomes read-only. */
export function RetirePlaceDialog({ place, onRetired, onClose }: RetireProps) {
  const t = useTranslations('admin.places.dialog.retire');
  const refresh = useRefresh();
  const mutation = useMutation<OverflowPlace, ApiError, string>({
    mutationFn: (reason) => retirePlace(place.id, reason),
    onSuccess: () => {
      refresh();
      onRetired();
    },
    onError: (error) => refresh(error),
  });
  return (
    <ReasonDialog
      title={t('title', { name: place.name })}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}
