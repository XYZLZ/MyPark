import { ApiError } from '@mypark/contracts';
import type { Translator } from '@/lib/i18n/translate-error';
import { translateError } from '@/lib/i18n/translate-error';

/** Refusals that keep step 1 open with "Continuar" disabled until the arrival changes (design 5.6). */
const BLOCKING = new Set([
  'reservation.capacity_reached',
  'reservation.no_space_now',
  'reservation.lot_closed',
  'reservation.beyond_horizon',
]);

export const asApiError = (error: unknown): ApiError | null => (error instanceof ApiError ? error : null);

export const isBlockingRefusal = (error: ApiError | null): boolean => error !== null && BLOCKING.has(error.code);

/** The inline text for a step 1 refusal. `t` is the `reserve` namespace; `translate` has no namespace. */
export function inlineMessage(error: ApiError, t: Translator, translate: Translator): string {
  switch (error.code) {
    case 'reservation.capacity_reached':
      return t('capacityReached');
    case 'reservation.no_space_now':
      return t('noSpaceNow.text');
    case 'reservation.lot_closed':
      return t('lotClosed');
    case 'reservation.beyond_horizon':
      return t('beyondHorizon');
    default:
      return translateError(translate, error);
  }
}
