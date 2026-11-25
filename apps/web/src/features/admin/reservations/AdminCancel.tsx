'use client';

import type { AdminReservationDetail, ApiError } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { cancelReservation } from '../api';
import { adminKeys } from '../keys';

type Choice = 'full' | 'none';

const isCancellable = (status: AdminReservationDetail['status']) => status === 'pending_payment' || status === 'confirmed';

/** "Cancelar reserva" and its dialog (M4-15, M4-37). The button shows only for the two cancellable states (§10 rule 1). */
export function AdminCancel({ reservation }: { reservation: AdminReservationDetail }) {
  const t = useTranslations('admin.reservations.cancel');
  // The time the dialog opened, so the preselection does not move while it is open.
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  if (!isCancellable(reservation.status)) return null;
  return (
    <>
      <Button variant="danger" onClick={() => setOpenedAt(Date.now())}>
        {t('open')}
      </Button>
      {openedAt !== null ? <CancelDialog reservation={reservation} openedAt={openedAt} onClose={() => setOpenedAt(null)} /> : null}
    </>
  );
}

function CancelDialog({ reservation, openedAt, onClose }: { reservation: AdminReservationDetail; openedAt: number; onClose: () => void }) {
  const t = useTranslations('admin.reservations.cancel');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const legendId = useId();
  const paid = reservation.status === 'confirmed';
  // What the driver rule gives: the fee back before the booked arrival, nothing at or after it (M4-37).
  const rule: Choice = Date.parse(reservation.arrival_at) > openedAt ? 'full' : 'none';
  const [choice, setChoice] = useState<Choice>(rule);

  const mutation = useMutation<AdminReservationDetail, ApiError, string>({
    mutationFn: (reason) => cancelReservation(reservation.id, { reason, refund: paid ? choice : 'none' }),
    onSuccess: (detail) => {
      queryClient.setQueryData(adminKeys.reservation(reservation.id), detail);
      void queryClient.invalidateQueries({ queryKey: adminKeys.reservation(reservation.id) });
      void queryClient.invalidateQueries({ queryKey: adminKeys.reservationsAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
      onClose();
    },
  });

  const amount = formatMoney(reservation.fee_cents, locale, (value) => tMoney('dop', { amount: value }));
  let consequence = t('unpaid');
  if (paid) consequence = choice === 'full' ? t('willRefund', { amount }) : t('willNotRefund');

  return (
    <ReasonDialog
      title={t('title')}
      consequence={consequence}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    >
      {paid ? (
        <fieldset className="mb-4 border-0 p-0">
          <legend id={legendId} className="mb-2 text-sm font-medium text-ink">
            {t('refundLegend')}
          </legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {(['full', 'none'] as const).map((value) => (
              <label key={value} className="inline-flex min-h-11 items-center gap-2 text-ink">
                <input
                  type="radio"
                  name="refund"
                  value={value}
                  checked={choice === value}
                  onChange={() => setChoice(value)}
                  className="size-5 accent-(--color-brand-navy)"
                />
                {t(value)}
              </label>
            ))}
          </div>
          {choice !== rule ? (
            <p role="status" className="mt-2 text-sm font-semibold text-status-stale">
              {t('exception')}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </ReasonDialog>
  );
}
