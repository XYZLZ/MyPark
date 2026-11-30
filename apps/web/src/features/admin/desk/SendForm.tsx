'use client';

import { ApiError, type OverflowPassResult, type OverflowPlace } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useRef } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import type { Locale } from '@/i18n/routing';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { createOverflowPass, listPlaces } from '../api';
import { adminKeys } from '../keys';
import { DeskFields, commonBody, useDeskForm, type DeskValues } from './DeskFields';
import { DeskResultDialog } from './DeskResultDialog';

/** `issued_today` already counts the passes inside, so it alone is what counts against the capacity. */
const isFull = (place: OverflowPlace) => place.issued_today >= place.capacity;

/** DeskPage watches this key to keep the form mounted while a pass request is out. */
export const SEND_KEY = ['admin', 'desk', 'send'] as const;

type Props = { initialPlate?: string };

/** "Enviar a un lugar alterno": a pass for a live place, valid until the lot's midnight. */
export function SendForm({ initialPlate = '' }: Props) {
  const t = useTranslations('admin.desk');
  const tr: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const inFlight = useRef(false);

  const places = useQuery({
    queryKey: adminKeys.deskPlaces,
    queryFn: ({ signal }) => listPlaces({ state: 'live', limit: 100, signal }),
    select: (page) => page.items.filter((place) => place.active),
  });

  const mutation = useMutation<OverflowPassResult, ApiError, DeskValues>({
    mutationFn: ({ place_id, ...values }) => createOverflowPass({ place_id, ...commonBody(values, locale) }),
    mutationKey: SEND_KEY,
    gcTime: 0,
    // Counts changed (or the place went away): read the picker again whatever the answer was.
    onSettled: () => {
      inFlight.current = false;
      void queryClient.invalidateQueries({ queryKey: adminKeys.placesAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.deskHistoryAll });
    },
  });
  const { form, message, banner } = useDeskForm({ withPlace: true, plate: initialPlate, error: mutation.error });

  function close() {
    mutation.reset();
    form.reset();
  }

  const error = mutation.error;
  const placeFull = error?.code === 'overflow_pass.place_full';
  const capacity = typeof error?.details.capacity === 'number' ? error.details.capacity : null;
  const placeField = (
    <Field.Root name="place_id" invalid={message('place_id') !== undefined}>
      <Field.Label>{t('form.place')}</Field.Label>
      <Field.Control>
        <select className={inputClass} {...form.register('place_id')}>
          <option value="">{t('form.placeChoose')}</option>
          {(places.data ?? []).map((place) => {
            const label = t('form.placeCount', { name: place.name, count: place.issued_today, capacity: place.capacity });
            return (
              <option key={place.id} value={place.id} disabled={isFull(place)}>
                {isFull(place) ? `${label} · ${t('form.placeFull')}` : label}
              </option>
            );
          })}
        </select>
      </Field.Control>
      <Field.Error message={message('place_id')} />
      {places.isError ? <p className="text-sm font-medium text-danger">{t('form.placesError')}</p> : null}
      {places.isSuccess && places.data.length === 0 ? <p className="text-sm text-ink-muted">{t('form.noPlaces')}</p> : null}
    </Field.Root>
  );

  function submit(values: DeskValues) {
    // No idempotency key: a second submit while one is in flight would issue a second pass.
    if (inFlight.current) return;
    inFlight.current = true;
    mutation.mutate(values);
  }

  return (
    <>
      <form
        noValidate
        onSubmit={(event) => void form.handleSubmit(submit)(event)}
      >
        <DeskFields form={form} message={message} before={placeField} />
        {placeFull && capacity !== null ? (
          <Banner tone="error">{t('errors.placeFull', { capacity })}</Banner>
        ) : banner ? (
          <Banner tone="error">{translateError(tr, banner)}</Banner>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" loading={mutation.isPending} loadingLabel={t('form.working')}>
            {t('send.submit')}
          </Button>
        </div>
      </form>
      {mutation.data ? <DeskResultDialog result={{ kind: 'pass', data: mutation.data }} onClose={close} /> : null}
    </>
  );
}
