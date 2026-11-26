'use client';

import type { AdminDevice, ApiError, DeviceSecretResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { OnceSecretDialog } from '@/components/admin/OnceSecretDialog';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { disableDevice, rotateDeviceKey } from '../api';
import { adminKeys } from '../keys';

type Props = { device: AdminDevice; onClose: () => void };

/** A refused action (already revoked, fleet device) means the row changed under the admin: read the list again. */
function useRefreshDevices() {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({ queryKey: adminKeys.devicesAll });
}

/**
 * "Nueva clave" (M4-28): the new secret goes from the `mutateAsync` result into local state, never into a
 * rendered `mutation.data`, and `reset()` on close drops it from the mutation cache too.
 */
export function RotateKeyDialog({ device, onClose }: Props) {
  const t = useTranslations('admin.devices.rotate');
  const refresh = useRefreshDevices();
  const [secret, setSecret] = useState<string | null>(null);
  const mutation = useMutation<DeviceSecretResult, ApiError, string>({
    mutationFn: (reason) => rotateDeviceKey(device.id, reason),
    gcTime: 0,
  });

  function close() {
    setSecret(null);
    mutation.reset();
    onClose();
  }

  function confirm(reason: string) {
    mutation.mutateAsync(reason).then(
      (result) => {
        setSecret(result.secret);
        refresh();
      },
      () => refresh(),
    );
  }

  if (secret !== null) return <OnceSecretDialog title={t('secretTitle', { name: device.name })} secret={secret} onClose={close} />;
  return (
    <ReasonDialog
      title={t('title')}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={confirm}
      onClose={close}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

/** "Desactivar": the device's events are refused from then on. A fleet device warns that the simulator stops working. */
export function DisableDeviceDialog({ device, onClose }: Props) {
  const t = useTranslations('admin.devices.disable');
  const refresh = useRefreshDevices();
  const mutation = useMutation<AdminDevice, ApiError, string>({
    mutationFn: (reason) => disableDevice(device.id, reason),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: () => refresh(),
  });
  return (
    <ReasonDialog
      title={t('title')}
      consequence={device.fleet ? t('consequenceFleet') : t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}
