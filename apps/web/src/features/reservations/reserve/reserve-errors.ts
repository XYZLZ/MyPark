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

/** The accessible request found no space: shown next to the checkbox, and the chosen time stays (U-5). */
export const isAccessibleRefusal = (error: ApiError | null): boolean => error?.code === 'reservation.no_accessible_space';

export const isBlockingRefusal = (error: ApiError | null): boolean => error !== null && BLOCKING.has(error.code);

export type Refusal = { tone: 'danger' | 'stale'; title: string; body: string | null };

/** The notice for a step 1 refusal. `t` is the `reserve` namespace; `translate` has no namespace. */
export function refusalNotice(error: ApiError, t: Translator, translate: Translator): Refusal {
  switch (error.code) {
    case 'reservation.capacity_reached':
      return { tone: 'danger', title: t('capacityReached.title'), body: t('capacityReached.body') };
    case 'reservation.no_space_now':
      return { tone: 'stale', title: t('noSpaceNow.title'), body: t('noSpaceNow.body') };
    case 'reservation.lot_closed':
      return { tone: 'danger', title: t('lotClosed.title'), body: t('lotClosed.body') };
    case 'reservation.beyond_horizon':
      return { tone: 'danger', title: t('beyondHorizon.title'), body: t('beyondHorizon.body') };
    default:
      return { tone: 'danger', title: translateError(translate, error), body: null };
  }
}
