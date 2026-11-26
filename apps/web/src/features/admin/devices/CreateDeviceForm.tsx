'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, createDeviceRequestSchema, DEVICE_KINDS, type CreateDeviceRequest, type DeviceSecretResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { OnceSecretDialog } from '@/components/admin/OnceSecretDialog';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { AuthField } from '@/features/auth/AuthField';
import { applyApiError } from '@/lib/forms/apply-api-error';
import { translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { createDevice } from '../api';
import { adminKeys } from '../keys';

const fieldsSchema = createDeviceRequestSchema.omit({ reason: true });
type Values = z.input<typeof fieldsSchema>;

/**
 * "Registrar dispositivo" (M4-28): kind and name, then the reason, then the secret in a dialog that shows it once.
 * The secret goes from the `mutateAsync` result into local state; `mutation.data` is never read, and `reset()` on
 * close drops it from the mutation cache.
 */
export function CreateDeviceForm() {
  const t = useTranslations('admin.devices');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const form = useForm<Values, unknown, z.output<typeof fieldsSchema>>({
    resolver: zodResolver(fieldsSchema),
    defaultValues: { kind: '' as Values['kind'], name: '' },
  });
  const { register, formState } = form;
  const [asking, setAsking] = useState(false);
  const [dialogError, setDialogError] = useState<ApiError | null>(null);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const mutation = useMutation<DeviceSecretResult, ApiError, CreateDeviceRequest>({ mutationFn: createDevice, gcTime: 0 });

  const message = (name: keyof Values) => {
    const found = formState.errors[name]?.message;
    return typeof found === 'string' ? translateFieldMessage(tr, found) : undefined;
  };
  const banner = formState.errors.root?.serverError?.message;

  function closeAsk() {
    setAsking(false);
    setDialogError(null);
  }

  function closeSecret() {
    setCreated(null);
    mutation.reset();
  }

  async function confirm(reason: string) {
    setDialogError(null);
    try {
      const result = await mutation.mutateAsync({ ...fieldsSchema.parse(form.getValues()), reason });
      setCreated({ name: result.device.name, secret: result.secret });
      form.reset();
      closeAsk();
      void queryClient.invalidateQueries({ queryKey: adminKeys.devicesAll });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'device.name_taken') {
        closeAsk();
        form.setError('name', { type: 'server', message: 'errors:device.name_taken' }, { shouldFocus: true });
      } else if (error instanceof ApiError && error.code === 'validation.failed') {
        closeAsk();
        applyApiError(form, error, tr);
      } else if (error instanceof ApiError) {
        setDialogError(error);
      } else {
        setDialogError(new ApiError({ code: 'internal.unexpected', message: 'not an api error' }));
      }
    }
  }

  return (
    <section aria-labelledby="create-device-heading" className="mb-4 rounded-panel bg-surface p-5 shadow-sm">
      <h2 id="create-device-heading" className="text-lg font-bold text-brand-navy">
        {t('create.title')}
      </h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('create.hint')}</p>
      {banner ? <Banner tone="error">{banner}</Banner> : null}
      <form
        noValidate
        onSubmit={form.handleSubmit(() => {
          form.clearErrors('root.serverError');
          setAsking(true);
        })}
        className="max-w-xl"
      >
        <AuthField name="kind" label={t('create.kind')} error={message('kind')}>
          <select className={inputClass} {...register('kind')}>
            <option value="">{t('create.kindPlaceholder')}</option>
            {DEVICE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`kind.${kind}`)}
              </option>
            ))}
          </select>
        </AuthField>
        <AuthField name="name" label={t('create.name')} error={message('name')}>
          <input type="text" autoComplete="off" spellCheck={false} className={inputClass} {...register('name')} />
        </AuthField>
        <Button type="submit">{t('create.submit')}</Button>
      </form>
      {asking ? (
        <ReasonDialog
          title={t('create.dialogTitle')}
          consequence={t('create.consequence')}
          confirmLabel={t('create.confirm')}
          onConfirm={(reason) => void confirm(reason)}
          onClose={closeAsk}
          pending={mutation.isPending}
          error={dialogError}
        />
      ) : null}
      {created ? <OnceSecretDialog title={t('create.secretTitle', { name: created.name })} secret={created.secret} onClose={closeSecret} /> : null}
    </section>
  );
}
