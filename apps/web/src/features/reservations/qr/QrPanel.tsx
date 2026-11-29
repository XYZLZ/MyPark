'use client';

import { ApiError, qrPhase, type Reservation } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Icon } from '@/features/lot/components/icons';
import type { Locale } from '@/i18n/routing';
import { shouldRetry } from '@/providers/query-provider';
import { formatClockAt } from '@/lib/format/time';
import { getReservationQr } from '../api';
import { reservationKeys } from '../keys';
import { AssignedSpace } from '../components/AssignedSpace';
import { DevCopyButton } from './DevCopyButton';
import { QrCode } from './QrCode';

/**
 * The QR side panel (design 6.1, M3C-3). The token is fetched only for a `confirmed` or
 * `checked_in` reservation outside the closed phase, is never cached after the panel goes
 * away (gcTime 0) and is never written anywhere but into the drawing.
 */
export function QrPanel({ reservation, now }: { reservation: Reservation; now: number }) {
  const t = useTranslations('qr');
  const errors = useTranslations('errors');
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();

  const { id, status, hold_window: window } = reservation;
  const windowPhase = qrPhase({ status, entry_valid_from: window.starts_at, entry_valid_until: window.ends_at }, now);

  const qr = useQuery({
    queryKey: reservationKeys.qr(id),
    queryFn: async ({ signal }) => {
      try {
        return await getReservationQr(id, signal);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'reservation.invalid_state') {
          // The reservation moved on (cancelled, expired): refresh its lists. The query is not removed from inside its own
          // function (that would cancel it and leave the panel loading); the error lands and the panel draws nothing.
          void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
          void queryClient.invalidateQueries({ queryKey: reservationKeys.one(id) });
        }
        throw error;
      }
    },
    enabled: windowPhase !== null && windowPhase !== 'closed',
    staleTime: Infinity,
    gcTime: 0,
    retry: (count, error) => !(error instanceof ApiError && error.code === 'reservation.invalid_state') && shouldRetry(count, error),
  });

  const moved = qr.error instanceof ApiError && qr.error.code === 'reservation.invalid_state';
  if (windowPhase === null || moved) return null;
  // The server's validity window wins once it is known; the hold window is the same until then.
  const phase = qr.data
    ? qrPhase({ status, entry_valid_from: qr.data.entry_valid_from, entry_valid_until: qr.data.entry_valid_until }, now)
    : windowPhase;
  const validFrom = qr.data?.entry_valid_from ?? window.starts_at;
  const validUntil = qr.data?.entry_valid_until ?? window.ends_at;

  if (phase === 'closed') {
    return (
      <div className="grid justify-items-center gap-2 text-center">
        <p className="text-[17px] font-bold text-brand-navy">{t('closed')}</p>
      </div>
    );
  }

  const faded = phase === 'before';
  return (
    <div className="relative grid justify-items-center gap-2.5 text-center">
      {phase === 'open' || phase === 'inside' ? (
        <p className="text-[17px] font-bold text-brand-navy">{phase === 'inside' ? t('inside') : t('open')}</p>
      ) : null}
      <div className="relative w-full max-w-70 rounded-panel bg-white p-3.5 shadow-[0_0_0_1px_var(--color-hairline)]" data-faded={faded}>
        {qr.data ? (
          <div className={faded ? 'opacity-20' : undefined}>
            <QrCode token={qr.data.token} />
          </div>
        ) : (
          <div className="grid aspect-square place-items-center text-sm text-ink-muted" aria-busy={qr.isPending}>
            {qr.isError ? errors('internal.unexpected') : null}
          </div>
        )}
        {faded ? (
          <div className="absolute inset-0 grid place-items-center">
            <span className="inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-2.5 text-[15px] font-bold text-brand-navy shadow-md">
              <Icon name="lock" className="size-4" />
              {t('before', { time: formatClockAt(validFrom, locale) })}
            </span>
          </div>
        ) : null}
      </div>
      {phase === 'open' ? <p className="text-sm text-ink-muted">{t('openUntil', { time: formatClockAt(validUntil, locale) })}</p> : null}
      <AssignedSpace reservation={reservation} compact />
      {qr.data ? <DevCopyButton token={qr.data.token} /> : null}
    </div>
  );
}
