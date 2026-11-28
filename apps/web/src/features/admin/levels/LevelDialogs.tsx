'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, parseFieldErrors, reasonSchema, type AdminBlock, type AdminLevel } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { useModalDialog } from '@/components/admin/useModalDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { createBlock, createLevel, retireBlock, retireLevel, updateBlock, updateLevel } from '../api';
import { adminKeys } from '../keys';

const codeSchema = z
  .string({ error: 'required' })
  .trim()
  .min(1, { error: 'required' })
  .regex(/^[A-Za-z0-9-]{1,10}$/, { error: 'pattern' });
const nameSchema = z.string({ error: 'required' }).trim().min(1, { error: 'required' }).max(40, { error: 'max:40' });
const sortSchema = z.string({ error: 'required' }).trim().regex(/^\d{1,3}$/, { error: 'integer' });

const createSchema = z.strictObject({ code: codeSchema, name: nameSchema, sort: sortSchema, reason: reasonSchema });
const editSchema = createSchema.omit({ code: true });
type CreateValues = z.input<typeof createSchema>;
type EditValues = z.input<typeof editSchema>;
type FormValues = Partial<CreateValues> & EditValues;

/** What the admin confirmed: `code` only when creating; `sort` already a number. */
type Confirmed = { code?: string; name: string; sort: number; reason: string };
type FieldName = 'code' | 'name' | 'sort' | 'reason';
const FIELDS: readonly FieldName[] = ['code', 'name', 'sort', 'reason'];

/** The server answer as one message per field (`rule`, `rule:param` or `errors:<code>`) and a leftover for the banner. */
function serverMessages(error: ApiError | null, codeTakenCode: string): { fields: Partial<Record<FieldName, string>>; banner: ApiError | null } {
  if (!error) return { fields: {}, banner: null };
  if (error.code === codeTakenCode) return { fields: { code: `errors:${error.code}` }, banner: null };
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

type LayoutDialogProps = {
  title: string;
  confirmLabel: string;
  /** Present when creating: the code field is shown and sent. */
  withCode: boolean;
  initial: { name: string; sort: number };
  codeTakenCode: string;
  onConfirm: (values: Confirmed) => void;
  onClose: () => void;
  pending: boolean;
  error: ApiError | null;
};

/** The shared form of the level and block dialogs: code (create only), name, order and the reason, in one modal. */
function LayoutDialog({ title, confirmLabel, withCode, initial, codeTakenCode, onConfirm, onClose, pending, error }: LayoutDialogProps) {
  const t = useTranslations('admin.levels.form');
  const tCommon = useTranslations('admin.common');
  const tr: Translator = useTranslations();
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, firstRef);
  const form = useForm<FormValues, unknown, FormValues>({
    resolver: zodResolver(withCode ? createSchema : editSchema) as never,
    defaultValues: { ...(withCode ? { code: '' } : {}), name: initial.name, sort: String(initial.sort), reason: '' },
  });
  const server = useMemo(() => serverMessages(error, codeTakenCode), [error, codeTakenCode]);

  const message = (name: FieldName): string | undefined => {
    const raw = form.formState.errors[name]?.message;
    const key = typeof raw === 'string' ? raw : server.fields[name];
    return key ? translateFieldMessage(tr, key) : undefined;
  };

  // Registered only when the field is shown: an edit's values must not carry a `code` key.
  const { ref: codeRef, ...codeRegistration } = withCode ? form.register('code') : ({} as ReturnType<typeof form.register>);
  const { ref: nameRef, ...nameRegistration } = form.register('name');
  const reasonMessage = message('reason');
  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="mb-4 text-lg font-semibold">
        {title}
      </h2>
      <form
        noValidate
        onSubmit={form.handleSubmit((values) =>
          onConfirm({ ...(withCode ? { code: values.code!.trim() } : {}), name: values.name.trim(), sort: Number(values.sort), reason: values.reason.trim() }),
        )}
      >
        {withCode ? (
          <Field.Root name="code" invalid={message('code') !== undefined}>
            <Field.Label>{t('code')}</Field.Label>
            <Field.Hint>{t('codeHint')}</Field.Hint>
            <Field.Control>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={10}
                className={inputClass}
                {...codeRegistration}
                ref={(node) => {
                  codeRef(node);
                  if (withCode) firstRef.current = node;
                }}
              />
            </Field.Control>
            <Field.Error message={message('code')} />
          </Field.Root>
        ) : null}
        <Field.Root name="name" invalid={message('name') !== undefined}>
          <Field.Label>{t('name')}</Field.Label>
          <Field.Control>
            <input
              type="text"
              autoComplete="off"
              maxLength={40}
              className={inputClass}
              {...nameRegistration}
              ref={(node) => {
                nameRef(node);
                if (!withCode) firstRef.current = node;
              }}
            />
          </Field.Control>
          <Field.Error message={message('name')} />
        </Field.Root>
        <Field.Root name="sort" invalid={message('sort') !== undefined}>
          <Field.Label>{t('sort')}</Field.Label>
          <Field.Hint>{t('sortHint')}</Field.Hint>
          <Field.Control>
            <input type="text" inputMode="numeric" autoComplete="off" className={inputClass} {...form.register('sort')} />
          </Field.Control>
          <Field.Error message={message('sort')} />
        </Field.Root>
        <Field.Root name="reason" invalid={reasonMessage !== undefined}>
          <Field.Label>{tCommon('reasonLabel')}</Field.Label>
          <Field.Hint>{tCommon('reasonHint')}</Field.Hint>
          <Field.Control>
            <textarea rows={3} maxLength={500} className={`${inputClass} h-auto py-3`} {...form.register('reason')} />
          </Field.Control>
          <Field.Error message={reasonMessage} />
        </Field.Root>
        {server.banner ? <Banner tone="error">{translateError(tr, server.banner)}</Banner> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button type="submit" loading={pending} loadingLabel={tCommon('working')}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** A refused write (retired meanwhile, not found) means the tree changed under the admin: read it again. */
function useRefreshLayout() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.levels });
    void queryClient.invalidateQueries({ queryKey: adminKeys.spacesAll });
  };
}

type LevelDialogProps = { level?: AdminLevel; defaultSort: number; onClose: () => void };

/** "Nuevo nivel" (no `level`) or "Editar nivel". The code is chosen once: an edit sends name, order and reason only. */
export function LevelDialog({ level, defaultSort, onClose }: LevelDialogProps) {
  const t = useTranslations('admin.levels.level');
  const refresh = useRefreshLayout();
  const mutation = useMutation<AdminLevel, ApiError, Confirmed>({
    mutationFn: ({ code, name, sort, reason }) =>
      level ? updateLevel(level.id, { name, sort, reason }) : createLevel({ code: code!, name, sort, reason }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (error) => {
      if (error.code !== 'validation.failed') refresh();
    },
  });
  return (
    <LayoutDialog
      title={level ? t('editTitle', { name: level.name }) : t('createTitle')}
      confirmLabel={level ? t('save') : t('create')}
      withCode={!level}
      initial={{ name: level?.name ?? '', sort: level?.sort ?? defaultSort }}
      codeTakenCode="level.code_taken"
      onConfirm={(values) => mutation.mutate(values)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

type BlockDialogProps = { level: AdminLevel; block?: AdminBlock; defaultSort: number; onClose: () => void };

/** "Nuevo bloque" in `level` (no `block`) or "Editar bloque". An edit never sends the code or the level. */
export function BlockDialog({ level, block, defaultSort, onClose }: BlockDialogProps) {
  const t = useTranslations('admin.levels.block');
  const refresh = useRefreshLayout();
  const mutation = useMutation<AdminBlock, ApiError, Confirmed>({
    mutationFn: ({ code, name, sort, reason }) =>
      block ? updateBlock(block.id, { name, sort, reason }) : createBlock({ level_id: level.id, code: code!, name, sort, reason }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (error) => {
      if (error.code !== 'validation.failed') refresh();
    },
  });
  return (
    <LayoutDialog
      title={block ? t('editTitle', { name: block.name }) : t('createTitle', { level: level.name })}
      confirmLabel={block ? t('save') : t('create')}
      withCode={!block}
      initial={{ name: block?.name ?? '', sort: block?.sort ?? defaultSort }}
      codeTakenCode="block.code_taken"
      onConfirm={(values) => mutation.mutate(values)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

/** Retires a level; the server refuses with `level.not_empty` while a block still holds a live space. */
export function RetireLevelDialog({ level, onClose }: { level: AdminLevel; onClose: () => void }) {
  const t = useTranslations('admin.levels.level.retire');
  const refresh = useRefreshLayout();
  const mutation = useMutation<AdminLevel, ApiError, string>({
    mutationFn: (reason) => retireLevel(level.id, reason),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: () => refresh(),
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

/** Retires a block; the server refuses with `block.not_empty` while it holds a live space. */
export function RetireBlockDialog({ block, onClose }: { block: AdminBlock; onClose: () => void }) {
  const t = useTranslations('admin.levels.block.retire');
  const refresh = useRefreshLayout();
  const mutation = useMutation<AdminBlock, ApiError, string>({
    mutationFn: (reason) => retireBlock(block.id, reason),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: () => refresh(),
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
