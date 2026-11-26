'use client';

import { inviteAdminRequestSchema } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';
import { AuthField } from '@/features/auth/AuthField';
import { useApiForm } from '@/lib/forms/use-api-form';
import { useToast } from '@/providers/toast-provider';
import { inviteAdmin } from '../api';
import { adminKeys } from '../keys';

const LOCALES = ['es-DO', 'en'] as const;

/** "Invitar a un administrador" (C17): keeps the M1 contract, so there is no reason step. 201 is new, 200 is a resend. */
export function InviteAdminForm() {
  const t = useTranslations('admin.admins.invite');
  const queryClient = useQueryClient();
  const toast = useToast();
  const [emailTaken, setEmailTaken] = useState(false);

  const { form, lock, bannerRef, serverError, fieldMessage, onSubmit, submitting } = useApiForm({
    schema: inviteAdminRequestSchema,
    defaultValues: { email: '', first_name: '', last_name: '', locale: 'es-DO' },
    submit: async (values, current) => {
      setEmailTaken(false);
      const { resent } = await inviteAdmin(values);
      void queryClient.invalidateQueries({ queryKey: adminKeys.admins });
      toast.show({ id: 'admin-invited', message: resent ? t('resent') : t('sent') });
      current.reset();
    },
    onError: (error) => {
      if (error.code !== 'user.email_taken') return false;
      setEmailTaken(true);
      return true;
    },
  });
  const { register } = form;

  return (
    <section aria-labelledby="invite-admin-heading" className="mb-4 rounded-panel bg-surface p-5 shadow-sm">
      <h2 id="invite-admin-heading" className="text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('hint')}</p>
      {serverError ? (
        <Banner tone="error" ref={bannerRef}>
          {serverError}
        </Banner>
      ) : null}
      <form noValidate onSubmit={onSubmit} className="max-w-xl">
        <AuthField name="email" label={t('email')} error={emailTaken ? t('emailTaken') : fieldMessage('email')}>
          <input
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
            {...register('email', { onChange: () => setEmailTaken(false) })}
          />
        </AuthField>
        <AuthField name="first_name" label={t('firstName')} error={fieldMessage('first_name')}>
          <input type="text" autoComplete="off" className={inputClass} {...register('first_name')} />
        </AuthField>
        <AuthField name="last_name" label={t('lastName')} error={fieldMessage('last_name')}>
          <input type="text" autoComplete="off" className={inputClass} {...register('last_name')} />
        </AuthField>
        <AuthField name="locale" label={t('locale')} error={fieldMessage('locale')}>
          <select className={inputClass} {...register('locale')}>
            {LOCALES.map((value) => (
              <option key={value} value={value}>
                {t(`locales.${value}`)}
              </option>
            ))}
          </select>
        </AuthField>
        <Button type="submit" loading={submitting} loadingLabel={t('submitting')} disabled={lock.locked}>
          {t('submit')}
        </Button>
      </form>
    </section>
  );
}
