import { ApiError, formatCardNumber } from '@mypark/contracts';
import type { TextInputProps } from 'react-native';

export type CardFields = { card_number: string; expiry: string; cvc: string };
export const EMPTY_CARD: CardFields = { card_number: '', expiry: '', cvc: '' };

const digitsOnly = (max: number) => (value: string) => value.replace(/\D/g, '').slice(0, max);

/** One `MM/AA` field (M3C-13): digits only, with the slash added after the month. */
export function formatExpiry(value: string): string {
  const d = digitsOnly(4)(value);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** How each card field cleans its value as it is typed, and what the OS autofill needs to know. */
export const CARD_FIELDS = {
  card_number: { label: 'pay.card.number', clean: formatCardNumber, autoComplete: 'cc-number', textContentType: 'creditCardNumber' },
  expiry: { label: 'pay.card.expiry', clean: formatExpiry, autoComplete: 'cc-exp', textContentType: 'creditCardExpiration' },
  cvc: { label: 'pay.card.cvc', clean: digitsOnly(4), autoComplete: 'cc-csc', textContentType: 'creditCardSecurityCode' },
} as const satisfies Record<
  keyof CardFields,
  { label: string; clean: (value: string) => string } & Pick<TextInputProps, 'autoComplete' | 'textContentType'>
>;

/** The server checks `exp_month` and `exp_year`; the form has one `expiry` field. */
export function onCardFields(error: ApiError): ApiError {
  const fields = Array.isArray(error.details.fields) ? (error.details.fields as { field?: unknown }[]) : [];
  const mapped = fields.map((f) => (f.field === 'exp_month' || f.field === 'exp_year' ? { ...f, field: 'expiry' } : f));
  return new ApiError({ code: error.code, message: error.message, details: { ...error.details, fields: mapped }, status: error.status });
}

export const sameCard = (a: CardFields, b: CardFields) => a.card_number === b.card_number && a.expiry === b.expiry && a.cvc === b.cvc;
