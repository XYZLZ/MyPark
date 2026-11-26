'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { parseIssueMessage, type ApiError } from '@mypark/contracts';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import type { FieldValues, Resolver } from 'react-hook-form';
import type { z } from 'zod';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import type { Locale } from '@/i18n/routing';
import { translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { lotLocalToIso } from '../lot/lotTime';

/** An input's raw text as a number, or `undefined` when empty or not a number. `scale` 100 turns pesos into centavos. */
export function toNumber(raw: unknown, scale = 1): number | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) return undefined;
  return scale === 1 ? value : Math.round(value * scale);
}

/** What the effective-from control holds: "now" (the server's default) or a `datetime-local` value in the lot time zone. */
export type ScheduleDraft = { schedule: boolean; effective_from: string };

/** `effective_from` for the request: omitted for "now"; an incomplete local value stays as typed so the schema reports it. */
export function effectiveFromOf(draft: ScheduleDraft): string | undefined {
  if (!draft.schedule) return undefined;
  return lotLocalToIso(draft.effective_from) ?? (draft.effective_from || 'incomplete');
}

/**
 * Validates a form with the contract request schema. `toBody` turns the raw inputs (pesos as text) into the request
 * shape (centavos, an ISO instant), so every issue keeps the contract field path. The reason is asked in the
 * dialog, once the form is valid: the schema validates the rest with a stand-in reason.
 */
export function versionResolver<V extends FieldValues, B extends FieldValues>(
  schema: z.ZodType,
  toBody: (values: V) => Record<string, unknown>,
): Resolver<V, unknown, B> {
  const base = zodResolver(schema as never);
  return ((values: V, context: unknown, options: unknown) =>
    base({ ...toBody(values), reason: 'reason' } as never, context as never, options as never)) as never;
}

/** A field message in words. The shared `min` and `max` rules count characters, so numbers get their own sentence. */
export function fieldText(tr: Translator, bound: (rule: 'min' | 'max', value: string) => string, message: string, show: (n: number) => string): string {
  const { rule, param } = parseIssueMessage(message);
  if ((rule === 'min' || rule === 'max') && param !== undefined && Number.isFinite(Number(param))) return bound(rule, show(Number(param)));
  return translateFieldMessage(tr, message);
}

/** `5 dic 2026, 10:00 a. m.` in Santo Domingo. Invalid gives `''`. */
export function formatWhen(at: string, locale: Locale): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' }).format(date);
}

type SaveOptions<Body, Saved> = {
  save: (body: Body & { reason: string }) => Promise<Saved>;
  queryKey: QueryKey;
  savedMessage: string;
  /** Puts any failure that is not about the date on the form (fields or banner). */
  applyError: (error: ApiError) => void;
  onSaved: () => void;
  dialog: { title: string; consequence: string; confirm: string };
};

/** The save step both version forms share: a reason dialog, then the request, then the form is told what failed. */
export function useVersionSave<Body extends object, Saved>({ save, queryKey, savedMessage, applyError, onSaved, dialog }: SaveOptions<Body, Saved>) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<Body | null>(null);
  /** Why the server refused `effective_from` (`past`, `too_far`, `taken`), or `invalid` for anything else. */
  const [effectiveError, setEffectiveError] = useState<string | null>(null);

  const mutation = useMutation<Saved, ApiError, { body: Body; reason: string }>({
    mutationFn: ({ body, reason }) => save({ ...body, reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      setPending(null);
      toast.show({ id: 'version-saved', message: savedMessage });
      onSaved();
    },
    onError: (error) => {
      // A missing reason stays in the dialog; anything else belongs to the form behind it.
      if (error.code === 'admin.reason_required') return;
      setPending(null);
      if (error.code === 'tariff.effective_from_invalid') {
        const reason = error.details.reason;
        setEffectiveError(typeof reason === 'string' ? reason : 'invalid');
        return;
      }
      applyError(error);
    },
  });

  const element: ReactNode = pending ? (
    <ReasonDialog
      title={dialog.title}
      consequence={dialog.consequence}
      confirmLabel={dialog.confirm}
      onConfirm={(reason) => mutation.mutate({ body: pending, reason })}
      onClose={() => {
        mutation.reset();
        setPending(null);
      }}
      pending={mutation.isPending}
      error={mutation.error?.code === 'admin.reason_required' ? mutation.error : null}
    />
  ) : null;

  return {
    dialog: element,
    effectiveError,
    clearEffectiveError: () => setEffectiveError(null),
    ask: (body: Body) => {
      setEffectiveError(null);
      mutation.reset();
      setPending(body);
    },
  };
}

/** Translates the `effective_from` messages: a half-typed date reads as "choose a complete date", a server reason as its own sentence. */
export function useEffectiveFromText(): (message: string | undefined, serverReason: string | null) => string | undefined {
  const t = useTranslations('admin.versions.effectiveFrom');
  return (message, serverReason) => {
    if (serverReason !== null) return t(serverReason as 'past');
    return message === undefined ? undefined : t('invalid');
  };
}
