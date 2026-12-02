'use client';

import { ApiError, REOPEN_MINUTES, type AdminReservationDetail } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { createArrivalException } from '../api';
import { adminKeys } from '../keys';

type ReopenMinutes = (typeof REOPEN_MINUTES)[number];
const DEFAULT_MINUTES: ReopenMinutes = 15;
const NOT_ELIGIBLE_REASONS = ['too_late', 'window_open', 'status', 'account'] as const;

/**
 * "Registrar excepción de llegada" (D1, D2). The server decides eligibility: the button shows whenever the detail
 * carries `reopenable_until`, and a stale click is answered by a 409 `arrival_exception.not_eligible` (ruling T8).
 */
export function ArrivalExceptionAction({ reservation }: { reservation: AdminReservationDetail }) {
  const t = useTranslations('admin.arrivalExceptions');
  const [open, setOpen] = useState(false);
  if (reservation.reopenable_until === null || reservation.arrival_exception !== null) return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t('open')}
      </Button>
      {open ? <ArrivalExceptionDialog reservation={reservation} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ArrivalExceptionDialog({ reservation, onClose }: { reservation: AdminReservationDetail; onClose: () => void }) {
  const t = useTranslations('admin.arrivalExceptions');
  const queryClient = useQueryClient();
  const minutesId = useId();
  const [minutes, setMinutes] = useState<ReopenMinutes>(DEFAULT_MINUTES);

  const mutation = useMutation<AdminReservationDetail, ApiError, string>({
    mutationFn: (reason) => createArrivalException(reservation.id, { reason, reopen_minutes: minutes }),
    onSuccess: (detail) => {
      queryClient.setQueryData(adminKeys.reservation(reservation.id), detail);
      void queryClient.invalidateQueries({ queryKey: adminKeys.reservation(reservation.id) });
      void queryClient.invalidateQueries({ queryKey: adminKeys.reservationsAll });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'arrival-exceptions'] });
      void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
      onClose();
    },
  });

  // `details.reason` of a not_eligible refusal names the rule that failed.
  const errorMessage = (error: ApiError) => {
    // The driver-facing copy of these two says "tú"; the admin acts for the driver.
    if (error.code === 'reservation.active_exists') return t('activeExists');
    if (error.code === 'reservation.capacity_reached') return t('capacityReached');
    if (error.code !== 'arrival_exception.not_eligible') return undefined;
    const found = NOT_ELIGIBLE_REASONS.find((reason) => reason === error.details.reason);
    return found ? t(`notEligible.${found}`) : undefined;
  };

  return (
    <ReasonDialog
      title={t('title')}
      consequence={t('consequence', { minutes })}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
      errorMessage={errorMessage}
    >
      <div className="mb-4 flex flex-col gap-1.5">
        <label htmlFor={minutesId} className="text-sm font-medium text-ink">
          {t('minutes')}
        </label>
        <select
          id={minutesId}
          className={inputClass}
          value={minutes}
          onChange={(event) => setMinutes(Number(event.target.value) as ReopenMinutes)}
        >
          {REOPEN_MINUTES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
    </ReasonDialog>
  );
}
