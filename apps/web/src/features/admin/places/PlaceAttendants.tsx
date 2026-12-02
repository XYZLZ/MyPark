'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, attendantInviteRequestSchema, parseFieldErrors, type Attendant, type OverflowPlace } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { useModalDialog } from '@/components/admin/useModalDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Locale } from '@/i18n/routing';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { inviteAttendant, listPlaceAttendants, revokeAttendant, type AttendantInvite } from '../api';
import { adminKeys } from '../keys';

type FormValues = { email: string; first_name: string; last_name: string; reason: string };
type FieldName = keyof FormValues;
const FIELDS: readonly FieldName[] = ['email', 'first_name', 'last_name', 'reason'];

/** The server answer as one message per field and a leftover for the banner. */
function serverMessages(error: ApiError | null): { fields: Partial<Record<FieldName, string>>; banner: ApiError | null } {
  if (!error) return { fields: {}, banner: null };
  if (error.code === 'admin.reason_required') return { fields: { reason: 'errors:admin.reason_required' }, banner: null };
  if (error.code !== 'validation.failed') return { fields: {}, banner: error };
  const fields: Partial<Record<FieldName, string>> = {};
  let leftover = false;
  const found = parseFieldErrors(error.details);
  for (const { field, rule, param } of found) {
    if ((FIELDS as readonly string[]).includes(field)) fields[field as FieldName] = param ? `${rule}:${param}` : rule;
    else leftover = true;
  }
  return { fields, banner: leftover || found.length === 0 ? error : null };
}

function InviteDialog({ place, onClose }: { place: OverflowPlace; onClose: () => void }) {
  const t = useTranslations('admin.places.attendants');
  const tCommon = useTranslations('admin.common');
  const tr: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const toast = useToast();
  const titleId = useId();
  const hintId = useId();
  const firstRef = useRef<HTMLInputElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, firstRef);

  const mutation = useMutation<AttendantInvite, ApiError, FormValues>({
    mutationFn: (values) => inviteAttendant(place.id, { ...values, locale }),
    onSuccess: ({ resent }) => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.placeAttendants(place.id) });
      toast.show({ id: 'attendant-invited', message: resent ? t('resent') : t('sent') });
      onClose();
    },
    onError: (error) => {
      // The place was retired or deactivated meanwhile: the page must read it again.
      if (error.code !== 'validation.failed') void queryClient.invalidateQueries({ queryKey: adminKeys.placesAll });
    },
  });
  const form = useForm<FormValues, unknown, FormValues>({
    resolver: zodResolver(attendantInviteRequestSchema) as never,
    defaultValues: { email: '', first_name: '', last_name: '', reason: '' },
  });
  const server = useMemo(() => serverMessages(mutation.error), [mutation.error]);
  const message = (name: FieldName): string | undefined => {
    const raw = form.formState.errors[name]?.message;
    const key = typeof raw === 'string' ? raw : server.fields[name];
    return key ? translateFieldMessage(tr, key) : undefined;
  };
  const { ref: emailRef, ...email } = form.register('email');

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      aria-describedby={hintId}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {t('form.title')}
      </h2>
      <p id={hintId} className="mt-2 mb-4 text-ink-muted">
        {t('form.hint')}
      </p>
      <form noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        <Field.Root name="email" invalid={message('email') !== undefined}>
          <Field.Label>{t('form.email')}</Field.Label>
          <Field.Control>
            <input
              type="email"
              inputMode="email"
              autoComplete="off"
              spellCheck={false}
              className={inputClass}
              {...email}
              ref={(node) => {
                emailRef(node);
                firstRef.current = node;
              }}
            />
          </Field.Control>
          <Field.Error message={message('email')} />
        </Field.Root>
        <Field.Root name="first_name" invalid={message('first_name') !== undefined}>
          <Field.Label>{t('form.firstName')}</Field.Label>
          <Field.Control>
            <input type="text" autoComplete="off" className={inputClass} {...form.register('first_name')} />
          </Field.Control>
          <Field.Error message={message('first_name')} />
        </Field.Root>
        <Field.Root name="last_name" invalid={message('last_name') !== undefined}>
          <Field.Label>{t('form.lastName')}</Field.Label>
          <Field.Control>
            <input type="text" autoComplete="off" className={inputClass} {...form.register('last_name')} />
          </Field.Control>
          <Field.Error message={message('last_name')} />
        </Field.Root>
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
            {t('form.submit')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function RevokeDialog({ placeId, attendant, onClose }: { placeId: string; attendant: Attendant; onClose: () => void }) {
  const t = useTranslations('admin.places.attendants.revokeDialog');
  const queryClient = useQueryClient();
  const mutation = useMutation<Attendant, ApiError, string>({
    mutationFn: (reason) => revokeAttendant(attendant.id, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.placeAttendants(placeId) });
      onClose();
    },
    onError: (error) => {
      if (error.code !== 'validation.failed' && error.code !== 'admin.reason_required') void queryClient.invalidateQueries({ queryKey: adminKeys.placeAttendants(placeId) });
    },
  });
  return (
    <ReasonDialog
      title={t('title')}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

type Dialog = { type: 'invite' } | { type: 'revoke'; attendant: Attendant };

/** The people who run the gate at a place. A retired or inactive place takes no new invitation; revoking stays possible. */
export function PlaceAttendants({ place, canInvite }: { place: OverflowPlace; canInvite: boolean }) {
  const t = useTranslations('admin.places.attendants');
  const tTable = useTranslations('admin.table');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const query = useQuery({ queryKey: adminKeys.placeAttendants(place.id), queryFn: ({ signal }) => listPlaceAttendants(place.id, signal) });

  let body;
  if (query.status === 'pending') {
    body = (
      <div role="status" aria-label={t('loading')} className="grid gap-2">
        <Skeleton />
        <Skeleton />
      </div>
    );
  } else if (query.status === 'error') {
    body = (
      <Banner tone="error">
        <p>{t('error')}</p>
        <Button variant="outline" className="mt-3" onClick={() => void query.refetch()}>
          {tTable('retry')}
        </Button>
      </Banner>
    );
  } else if (query.data.length === 0) {
    body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  } else {
    body = (
      <ul className="grid gap-3">
        {query.data.map((attendant) => {
          const name = `${attendant.first_name} ${attendant.last_name}`;
          return (
            <li key={attendant.id} className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-hairline p-3">
              <div className="min-w-0">
                <p className="font-semibold break-words [overflow-wrap:anywhere]">{name}</p>
                <p className="text-sm text-ink-muted break-all">{attendant.email}</p>
              </div>
              <AdminStatusPill kind="invite" status={attendant.status} />
              {attendant.status !== 'suspended' ? (
                <Button variant="outline" aria-label={t('revokeLabel', { name })} onClick={() => setDialog({ type: 'revoke', attendant })}>
                  {t('revoke')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section aria-labelledby="place-attendants-heading" className="min-w-0 rounded-panel bg-surface p-4 shadow-sm sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="place-attendants-heading" className="text-lg font-semibold">
          {t('title')}
        </h2>
        {canInvite ? <Button onClick={() => setDialog({ type: 'invite' })}>{t('invite')}</Button> : null}
      </div>
      {body}
      {dialog?.type === 'invite' ? <InviteDialog place={place} onClose={() => setDialog(null)} /> : null}
      {dialog?.type === 'revoke' ? <RevokeDialog placeId={place.id} attendant={dialog.attendant} onClose={() => setDialog(null)} /> : null}
    </section>
  );
}
