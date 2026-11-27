'use client';

import type { AlertDetail, ApiError } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/providers/toast-provider';
import { resolveAlert } from '../api';
import { adminKeys } from '../keys';

/** "Resolver" and its dialog, which asks for a note (M4-16). Only an open alert has the button. */
export function ResolveAction({ alert, onDone }: { alert: AlertDetail; onDone?: () => void }) {
  const t = useTranslations('admin.alerts.resolve');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const refreshReservation = () => {
    if (alert.reservation_id) void queryClient.invalidateQueries({ queryKey: adminKeys.reservation(alert.reservation_id) });
  };

  const mutation = useMutation<AlertDetail, ApiError, string>({
    mutationFn: (note) => resolveAlert(alert.id, note),
    onSuccess: (detail) => {
      queryClient.setQueryData(adminKeys.alert(alert.id), detail);
      // The answer is the fresh detail: refresh the lists and the reservation, not the detail again.
      void queryClient.invalidateQueries({ queryKey: adminKeys.alertsAll, predicate: (query) => query.queryKey[2] !== 'detail' });
      refreshReservation();
      toast.show({ id: 'alert-resolved', message: t('done') });
      setOpen(false);
      onDone?.();
    },
    // `alert.already_resolved` stays inline in the dialog; the refetch shows the state behind it.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.alertsAll });
      refreshReservation();
    },
  });

  // Only the button depends on the state: a refetch that resolves the alert must not unmount an open dialog and its error.
  return (
    <>
      {alert.state === 'open' ? <Button onClick={() => setOpen(true)}>{t('open')}</Button> : null}
      {open ? (
        <ReasonDialog
          title={t('title')}
          consequence={t('consequence')}
          label={t('noteLabel')}
          confirmLabel={t('confirm')}
          onConfirm={(note) => mutation.mutate(note)}
          onClose={() => {
            mutation.reset();
            setOpen(false);
            // A 409 may have resolved the alert behind the dialog: the button is gone, so land on the title.
            if (alert.state !== 'open') onDone?.();
          }}
          pending={mutation.isPending}
          error={mutation.error}
        />
      ) : null}
    </>
  );
}
