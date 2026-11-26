'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, registerCardRequestSchema } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { AuthField } from '@/features/auth/AuthField';
import { applyApiError } from '@/lib/forms/apply-api-error';
import { translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { registerCard } from '../api';
import { adminKeys } from '../keys';

const fieldsSchema = registerCardRequestSchema.omit({ reason: true });
type Values = z.input<typeof fieldsSchema>;

/**
 * "Registrar tarjeta" (C20, M4-29): the admin types the UID once, then gives the reason.
 * The UID is held only by the form fields: it is sent with a plain call (no mutation cache),
 * never goes in a query key or the URL, and leaves the DOM once the card is registered.
 */
export function RegisterCardForm() {
  const t = useTranslations('admin.cards.register');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<Values, unknown, z.output<typeof fieldsSchema>>({
    resolver: zodResolver(fieldsSchema),
    defaultValues: { card_uid: '', holder_name: '', employee_code: '' },
  });
  const { register, formState } = form;
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [dialogError, setDialogError] = useState<ApiError | null>(null);

  const message = (name: keyof Values) => {
    const found = formState.errors[name]?.message;
    return typeof found === 'string' ? translateFieldMessage(tr, found) : undefined;
  };
  const banner = formState.errors.root?.serverError?.message;

  function close() {
    setAsking(false);
    setDialogError(null);
  }

  async function confirm(reason: string) {
    setPending(true);
    setDialogError(null);
    try {
      await registerCard({ ...fieldsSchema.parse(form.getValues()), reason });
      form.reset();
      close();
      void queryClient.invalidateQueries({ queryKey: adminKeys.cardsAll });
      toast.show({ id: 'card-registered', message: t('registered') });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'card.uid_taken') {
        close();
        form.setError('card_uid', { type: 'server', message: 'errors:card.uid_taken' }, { shouldFocus: true });
      } else if (error instanceof ApiError && error.code === 'validation.failed') {
        close();
        applyApiError(form, error, tr);
      } else if (error instanceof ApiError) {
        // A missing reason or a failure to retry: the dialog stays and shows it.
        setDialogError(error);
      } else {
        setDialogError(new ApiError({ code: 'internal.unexpected', message: 'not an api error' }));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="register-card-heading" className="mb-4 rounded-panel bg-surface p-5 shadow-sm">
      <h2 id="register-card-heading" className="text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('hint')}</p>
      {banner ? <Banner tone="error">{banner}</Banner> : null}
      <form
        noValidate
        onSubmit={form.handleSubmit(() => {
          form.clearErrors('root.serverError');
          setAsking(true);
        })}
        className="max-w-xl"
      >
        <AuthField name="card_uid" label={t('uid')} error={message('card_uid')}>
          <input
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className={`${inputClass} font-mono`}
            {...register('card_uid')}
          />
        </AuthField>
        <AuthField name="holder_name" label={t('holder')} error={message('holder_name')}>
          <input type="text" autoComplete="off" className={inputClass} {...register('holder_name')} />
        </AuthField>
        <AuthField name="employee_code" label={t('code')} error={message('employee_code')}>
          <input type="text" autoComplete="off" className={inputClass} {...register('employee_code')} />
        </AuthField>
        <Button type="submit">{t('submit')}</Button>
      </form>
      {asking ? (
        <ReasonDialog
          title={t('dialogTitle')}
          consequence={t('consequence')}
          confirmLabel={t('confirm')}
          onConfirm={(reason) => void confirm(reason)}
          onClose={close}
          pending={pending}
          error={dialogError}
        />
      ) : null}
    </section>
  );
}
