'use client';

import { ApiError, type DeskTicketResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { createDeskTicket } from '../api';
import { adminKeys } from '../keys';
import { DeskFields, commonBody, useDeskForm, type DeskValues } from './DeskFields';
import { DeskResultDialog } from './DeskResultDialog';

type Props = { onSendInstead: (plate: string) => void; sendDisabled?: boolean };

/** "Admitir aquí": records the entry now and issues a ticket the driver pays at the station. */
export function AdmitForm({ onSendInstead, sendDisabled = false }: Props) {
  const t = useTranslations('admin.desk');
  const tr: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  // Set before `mutate`, cleared when the request settles: `isPending` lags a render, and a second stay is not recoverable.
  const inFlight = useRef(false);
  // `gcTime: 0` drops the result from the mutation cache once nothing observes it; `reset()` clears it on close.
  const mutation = useMutation<DeskTicketResult, ApiError, DeskValues>({
    mutationFn: (values) => createDeskTicket(commonBody(values, locale)),
    gcTime: 0,
    onSettled: () => {
      inFlight.current = false;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.staysAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: adminKeys.deskHistoryAll });
    },
  });
  const { form, message, banner } = useDeskForm({ withPlace: false, plate: '', error: mutation.error });
  const lotFull = mutation.error?.code === 'gate.lot_full';

  function close() {
    mutation.reset();
    form.reset();
  }

  function submit(values: DeskValues) {
    // No idempotency key: a second submit while one is in flight would create a second stay.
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
        <DeskFields form={form} message={message} />
        {lotFull ? (
          <Banner tone="error">
            <p>{t('errors.lotFull')}</p>
            <Button variant="outline"
              className="mt-2"
              disabled={sendDisabled}
              onClick={() => {
                const plate = form.getValues('plate').trim();
                mutation.reset();
                onSendInstead(plate);
              }}>
              {t('errors.sendInstead')}
            </Button>
          </Banner>
        ) : banner ? (
          <Banner tone="error">{translateError(tr, banner)}</Banner>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" loading={mutation.isPending} loadingLabel={t('form.working')}>
            {t('admit.submit')}
          </Button>
        </div>
      </form>
      {mutation.data ? <DeskResultDialog result={{ kind: 'ticket', data: mutation.data }} onClose={close} /> : null}
    </>
  );
}
