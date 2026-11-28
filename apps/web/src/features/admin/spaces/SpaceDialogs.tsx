'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, parseFieldErrors, reasonSchema, type AdminLevel, type AdminSpace } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useMemo, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { useModalDialog } from '@/components/admin/useModalDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDayMonth } from '@/lib/format/time';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { createSpace, retireSpace, updateSpace } from '../api';
import { adminKeys } from '../keys';

const KINDS = ['standard', 'accessible'] as const satisfies readonly AdminSpace['kind'][];

const createSchema = z.strictObject({
  code: z
    .string({ error: 'required' })
    .trim()
    .min(1, { error: 'required' })
    .regex(/^[A-Za-z0-9-]{1,10}$/, { error: 'pattern' }),
  block_id: z.string({ error: 'required' }).min(1, { error: 'required' }),
  kind: z.enum(KINDS, { error: 'required' }),
  reason: reasonSchema,
});
const editSchema = createSchema.omit({ code: true });
type FormValues = Partial<z.input<typeof createSchema>> & z.input<typeof editSchema>;

/** What the admin confirmed: `code` only when creating (the server upper-cases it). */
type Confirmed = { code?: string; block_id: string; kind: AdminSpace['kind']; reason: string };
type FieldName = 'code' | 'block_id' | 'kind' | 'reason';
const FIELDS: readonly FieldName[] = ['code', 'block_id', 'kind', 'reason'];

/** The server answer as one message per field (`rule`, `rule:param` or `errors:<code>`) and a leftover for the banner. */
function serverMessages(error: ApiError | null): { fields: Partial<Record<FieldName, string>>; banner: ApiError | null } {
  if (!error) return { fields: {}, banner: null };
  if (error.code === 'space.code_taken') return { fields: { code: `errors:${error.code}` }, banner: null };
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

/** A refused write (retired meanwhile, occupied, not found) means the lot changed under the admin: read the lists again. */
function useRefresh() {
  const queryClient = useQueryClient();
  return (error?: ApiError) => {
    if (error?.code === 'validation.failed') return;
    void queryClient.invalidateQueries({ queryKey: adminKeys.spacesAll });
    void queryClient.invalidateQueries({ queryKey: adminKeys.levels });
    void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
  };
}

type SpaceDialogProps = {
  /** Absent when creating. */
  space?: AdminSpace;
  /** The levels tree: only live levels and live blocks are offered. */
  levels: readonly AdminLevel[];
  onClose: () => void;
};

/** "Nuevo espacio" (no `space`) or "Editar {code}". The code is chosen once: an edit sends block, kind and reason only. */
export function SpaceDialog({ space, levels, onClose }: SpaceDialogProps) {
  const t = useTranslations('admin.spaces');
  const tCommon = useTranslations('admin.common');
  const tr: Translator = useTranslations();
  const refresh = useRefresh();
  const titleId = useId();
  const kindLegendId = useId();
  const firstRef = useRef<HTMLElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, firstRef);
  const creating = space === undefined;

  const mutation = useMutation<AdminSpace, ApiError, Confirmed>({
    mutationFn: ({ code, ...body }) => (space ? updateSpace(space.code, body) : createSpace({ code: code!, ...body })),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (error) => refresh(error),
  });

  const form = useForm<FormValues, unknown, FormValues>({
    resolver: zodResolver(creating ? createSchema : editSchema) as never,
    defaultValues: { ...(creating ? { code: '' } : {}), block_id: space?.block.id ?? '', kind: space?.kind ?? 'standard', reason: '' },
  });
  const server = useMemo(() => serverMessages(mutation.error), [mutation.error]);
  const message = (name: FieldName): string | undefined => {
    const raw = form.formState.errors[name]?.message;
    const key = typeof raw === 'string' ? raw : server.fields[name];
    return key ? translateFieldMessage(tr, key) : undefined;
  };

  // Registered only when shown: an edit's values must not carry a `code` key.
  const codeRegistration = creating ? form.register('code') : null;
  const { ref: blockRef, ...blockRegistration } = form.register('block_id');
  const kind = useWatch({ control: form.control, name: 'kind' });
  const liveLevels = levels.filter((level) => level.retired_at === null);

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="mb-4 text-lg font-semibold">
        {space ? t('dialog.edit.title', { code: space.code }) : t('dialog.create.title')}
      </h2>
      <form
        noValidate
        onSubmit={form.handleSubmit((values) =>
          mutation.mutate({
            ...(creating ? { code: values.code!.trim() } : {}),
            block_id: values.block_id,
            kind: values.kind!,
            reason: values.reason.trim(),
          }),
        )}
      >
        {codeRegistration ? (
          <Field.Root name="code" invalid={message('code') !== undefined}>
            <Field.Label>{t('form.code')}</Field.Label>
            <Field.Hint>{t('form.codeHint')}</Field.Hint>
            <Field.Control>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={10}
                className={inputClass}
                {...codeRegistration}
                ref={(node) => {
                  codeRegistration.ref(node);
                  firstRef.current = node;
                }}
                onBlur={(event) => {
                  // The server upper-cases the code; show the same text the admin is about to create.
                  form.setValue('code', event.target.value.trim().toUpperCase());
                  return codeRegistration.onBlur(event);
                }}
              />
            </Field.Control>
            <Field.Error message={message('code')} />
          </Field.Root>
        ) : null}
        <Field.Root name="block_id" invalid={message('block_id') !== undefined}>
          <Field.Label>{t('form.block')}</Field.Label>
          <Field.Control>
            <select
              className={inputClass}
              {...blockRegistration}
              ref={(node) => {
                blockRef(node);
                if (!creating) firstRef.current = node;
              }}
            >
              <option value="">{t('form.blockPlaceholder')}</option>
              {liveLevels.map((level) => (
                <optgroup key={level.id} label={level.name}>
                  {level.blocks
                    .filter((block) => block.retired_at === null)
                    .map((block) => (
                      <option key={block.id} value={block.id}>
                        {`${level.name} · ${block.name}`}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </Field.Control>
          <Field.Error message={message('block_id')} />
        </Field.Root>
        <fieldset className="mb-4 border-0 p-0">
          <legend id={kindLegendId} className="mb-2 text-sm font-medium text-ink">
            {t('form.kind')}
          </legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {KINDS.map((value) => (
              <label key={value} className="inline-flex min-h-11 items-center gap-2 text-ink">
                <input
                  type="radio"
                  value={value}
                  checked={kind === value}
                  onChange={() => form.setValue('kind', value)}
                  name="kind"
                  className="size-5 accent-(--color-brand-navy)"
                />
                {t(`kind.${value}`)}
              </label>
            ))}
          </div>
          {message('kind') ? <p className="mt-1 text-sm text-danger">{message('kind')}</p> : null}
        </fieldset>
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
            {space ? t('dialog.edit.confirm') : t('dialog.create.confirm')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** `retire_over_cap` carries the first slot that would hold too many reservations: show it in the lot time zone. */
function inLotTime(error: ApiError | null, locale: Locale): ApiError | null {
  if (!error || error.code !== 'space.retire_over_cap') return error;
  const raw = error.details.slot_start;
  const slot = typeof raw === 'string' ? `${formatDayMonth(raw, locale)} ${formatClock(raw, locale)}`.trim() : '';
  return new ApiError({ code: error.code, message: error.message, status: error.status, details: { ...error.details, slot_start: slot || String(raw ?? '') } });
}

type RetireProps = { space: AdminSpace; onRetired: () => void; onClose: () => void };

/** Retires a space (design D6): hidden from the map, kept in the history, its code never reused. */
export function RetireSpaceDialog({ space, onRetired, onClose }: RetireProps) {
  const t = useTranslations('admin.spaces.dialog.retire');
  const locale = useLocale() as Locale;
  const refresh = useRefresh();
  const mutation = useMutation<AdminSpace, ApiError, string>({
    mutationFn: (reason) => retireSpace(space.code, reason),
    onSuccess: () => {
      refresh();
      onRetired();
    },
    onError: (error) => refresh(error),
  });
  return (
    <ReasonDialog
      title={t('title', { code: space.code })}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={inLotTime(mutation.error, locale)}
    />
  );
}
