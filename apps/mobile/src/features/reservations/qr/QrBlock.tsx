import { ApiError, qrPhase, savedQrRecordSchema, type Reservation, type SavedQrRecord } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useWindowDimensions, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { formatClockAt } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { getReservationQr } from '../api';
import { reservationKeys } from '../keys';
import { AssignedSpace } from '../components/AssignedSpace';
import { fetchAndRememberQr } from '../useProactiveQrSave';
import { fitQr, QrTile, qrRoom } from './QrTile';
import { useBrightness } from './useBrightness';

type Phase = NonNullable<ReturnType<typeof qrPhase>>;
type Source = { token: string; validFrom: string; validUntil: string };

const isInvalidState = (error: unknown) => error instanceof ApiError && error.code === 'reservation.invalid_state';

/** A padlock drawn with views, so it needs no icon font. Decorative: the text beside it says "Abre a ...". */
function Lock() {
  return (
    <View testID="qr-lock" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="items-center">
      <View className="h-2 w-3 rounded-t-full border-2 border-b-0 border-brand-navy" />
      <View className="h-2.5 w-4 rounded-sm bg-brand-navy" />
    </View>
  );
}

/** The drawing for one phase. `source` is null while there is no token to draw (loading, or nothing could be fetched). */
function QrView({ phase, source, pending, failed }: { phase: Phase; source: Source | null; pending: boolean; failed: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const room = qrRoom(useWindowDimensions().width);
  // The placeholder takes the room a real token's QR (41 modules) would.
  const placeholder = fitQr(room, 41).size;
  // A QR that is not shown in its open window does not raise the screen (M3C-29): faded, closed or not drawn at all.
  useBrightness(source !== null && (phase === 'open' || phase === 'inside'));

  if (phase === 'closed') {
    return (
      <AppText weight="bold" className="text-center text-brand-navy">
        {t('qr.closed')}
      </AppText>
    );
  }
  const faded = phase === 'before';
  return (
    <View className="items-center gap-2">
      {phase === 'open' || phase === 'inside' ? (
        <AppText weight="bold" className="text-center text-brand-navy">
          {phase === 'inside' ? t('qr.inside') : t('qr.open')}
        </AppText>
      ) : null}
      <View className="items-center justify-center overflow-hidden rounded-lg border border-hairline bg-white">
        {source ? (
          <View testID="qr-drawing" style={{ opacity: faded ? 0.2 : 1 }}>
            <QrTile token={source.token} size={room} />
          </View>
        ) : (
          <View
            accessible={pending}
            accessibilityRole={pending ? 'progressbar' : undefined}
            accessibilityLabel={pending ? t('reservations.loading') : undefined}
            style={{ width: placeholder, height: placeholder }}
            className="items-center justify-center"
          >
            {failed ? (
              <AppText variant="caption" className="text-center text-ink">
                {t('reservations.loadError')}
              </AppText>
            ) : null}
          </View>
        )}
        {faded && source ? (
          <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
            <View className="flex-row items-center gap-2 rounded-full border border-hairline bg-white px-4 py-2">
              <Lock />
              <AppText weight="bold" className="text-brand-navy">
                {t('qr.before', { time: formatClockAt(source.validFrom, language) })}
              </AppText>
            </View>
          </View>
        ) : null}
      </View>
      {phase === 'open' && source ? <AppText variant="caption">{t('qr.openUntil', { time: formatClockAt(source.validUntil, language) })}</AppText> : null}
    </View>
  );
}

/** A saved record, drawn in its phase from the device clock (the offline view). A record that fails validation draws nothing. */
function RecordQr({ record, now }: { record: SavedQrRecord; now: number }) {
  const parsed = savedQrRecordSchema.safeParse(record);
  const valid = parsed.success ? parsed.data : null;
  const phase = valid ? qrPhase({ status: valid.status, entry_valid_from: valid.entry_valid_from, entry_valid_until: valid.entry_valid_until }, now) : null;
  if (!valid || phase === null) return null;
  return <QrView phase={phase} source={{ token: valid.token, validFrom: valid.entry_valid_from, validUntil: valid.entry_valid_until }} pending={false} failed={false} />;
}

/**
 * The reservation's QR (design 6.1, M3C-3). The token is fetched only for a `confirmed` or `checked_in` reservation outside
 * the closed phase and is never cached after the block goes away (gcTime 0). When `/qr` cannot be fetched, the saved copy
 * (already validated by `savedQr`) is drawn instead; a 409 means the reservation moved on, so that copy is dropped, not used.
 */
function ReservationQr({ reservation, now }: { reservation: Reservation; now: number }) {
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => (s.status === 'signedIn' ? (s.user?.id ?? null) : null));
  const { id, status, hold_window: window } = reservation;
  const windowPhase = qrPhase({ status, entry_valid_from: window.starts_at, entry_valid_until: window.ends_at }, now);

  const qr = useQuery({
    queryKey: reservationKeys.qr(id),
    queryFn: async () => {
      try {
        // A signed-in driver's fetch also saves the record (§6.2) and shares an in-flight proactive request.
        return userId ? await fetchAndRememberQr(userId, reservation) : await getReservationQr(id);
      } catch (error) {
        if (isInvalidState(error)) {
          // The reservation moved on. The error lands in this query (it is not removed from inside itself: that would cancel
          // it and leave the block loading); the saved copy goes and cannot be written back, and the lists refetch.
          void savedQr.remove(id, userId ?? undefined);
          void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
          void queryClient.invalidateQueries({ queryKey: reservationKeys.one(id) });
        }
        throw error;
      }
    },
    enabled: windowPhase !== null && windowPhase !== 'closed',
    staleTime: Infinity,
    gcTime: 0,
    // No retry: with no connection the saved copy should appear at once, and a focus refetches an errored query anyway.
    retry: false,
  });
  const moved = isInvalidState(qr.error);
  const saved = useQuery({
    queryKey: ['saved-qr', userId, id],
    queryFn: async () => (await savedQr.read(userId ?? '', now)).find((r) => r.reservation_id === id) ?? null,
    enabled: userId !== null && qr.isError && !moved,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  // A 409 means no QR for this reservation any more: nothing is drawn, not even a loading state.
  if (windowPhase === null || moved) return null;
  const record = saved.data ?? null;
  const source: Source | null = qr.data
    ? { token: qr.data.token, validFrom: qr.data.entry_valid_from, validUntil: qr.data.entry_valid_until }
    : record
      ? { token: record.token, validFrom: record.entry_valid_from, validUntil: record.entry_valid_until }
      : null;
  // The server's validity window wins once it is known; the hold window is the same until then.
  const phase = source ? qrPhase({ status, entry_valid_from: source.validFrom, entry_valid_until: source.validUntil }, now) : windowPhase;
  if (phase === null) return null;
  return (
    <View className="gap-2">
      <QrView phase={phase} source={source} pending={qr.isPending || saved.isFetching} failed={qr.isError && source === null} />
      <View className="items-center">
        <AssignedSpace reservation={reservation} compact />
      </View>
    </View>
  );
}

type Props = { now: number } & ({ reservation: Reservation; record?: never } | { record: SavedQrRecord; reservation?: never });

/** The QR in its phase, for a live reservation or for a saved record. `now` is the edge clock, in ms. */
export function QrBlock({ reservation, record, now }: Props) {
  if (record) return <RecordQr record={record} now={now} />;
  return <ReservationQr reservation={reservation} now={now} />;
}
