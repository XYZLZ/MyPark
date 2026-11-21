import { ApiError } from '@mypark/contracts';
import type { ChangeEvent } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { Field, inputClass } from '@/components/ui/Field';

export const digitsOnly = (max: number) => (value: string) => value.replace(/\D/g, '').slice(0, max);

/** One `MM/AA` field (M3C-13): digits only, with the slash added after the month. */
export function formatExpiry(value: string): string {
  const d = digitsOnly(4)(value);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** The server checks `exp_month` and `exp_year`; the form has one `expiry` field. */
export function onCardFields(error: ApiError): ApiError {
  const fields = Array.isArray(error.details.fields) ? (error.details.fields as Array<{ field?: unknown }>) : [];
  const mapped = fields.map((f) => (f.field === 'exp_month' || f.field === 'exp_year' ? { ...f, field: 'expiry' } : f));
  return new ApiError({ code: error.code, message: error.message, details: { ...error.details, fields: mapped }, status: error.status });
}

/** A numeric card input that formats as the driver types (M3C-13). Its value lives only in the form. */
export function CardField({
  field,
  label,
  error,
  format,
  autoComplete,
  readOnly,
}: {
  field: UseFormRegisterReturn;
  label: string;
  error?: string;
  format: (value: string) => string;
  autoComplete: 'cc-number' | 'cc-exp' | 'cc-csc';
  readOnly: boolean;
}) {
  return (
    <Field.Root name={field.name} invalid={error !== undefined}>
      <Field.Label>{label}</Field.Label>
      <Field.Control>
        <input
          {...field}
          className={`${inputClass} tabular-nums`}
          inputMode="numeric"
          autoComplete={autoComplete}
          readOnly={readOnly}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            event.target.value = format(event.target.value);
            void field.onChange(event);
          }}
        />
      </Field.Control>
      <Field.Error message={error} />
    </Field.Root>
  );
}
