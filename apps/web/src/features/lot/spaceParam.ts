import { SPACE_CODE_PATTERN } from '@mypark/contracts';

/** A `?level=` or `?space=` value from the URL: an upper-cased code, or undefined for anything else (arrays, empty, bad pattern). */
export function codeParam(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  return SPACE_CODE_PATTERN.test(code) ? code : undefined;
}
