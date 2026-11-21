'use client';

import { ApiError, blocksCreate, canChangeVehicle, cancelOutcome, type Reservation } from '@mypark/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, buttonClass } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { listReservations } from './api';
import { CancelControl, CancelResult } from './CancelControl';
import { ActiveReservationBlock } from './components/ActiveReservationBlock';
import { HistoryTable } from './components/HistoryTable';
import { reservationKeys } from './keys';
import { QrPanel } from './qr/QrPanel';
import { useActiveReservations } from './useActiveReservations';
import { useEdgeClock } from './useEdgeClock';
import { ReserveNotice } from './reserve/ReserveNotice';

const hasQr = (r: Reservation) => r.status === 'confirmed' || r.status === 'checked_in';

/** Mis reservas (design 4.1, M3C-3): the active blocks and the history on the left, a QR panel per active reservation beside them. */
export function MyReservations({ lotId, origin, notice }: { lotId?: string; origin?: string | null; notice?: 'vehicle_change_closed' }) {
  const t = useTranslations('reservations');
  // A cancelled reservation leaves the active list at once, so its result is kept here.
  const [cancelled, setCancelled] = useState<Reservation[]>([]);
  // A failed cancel can end with a refetch that removes the control (invalid_state), so its message is kept here too.
  const [failures, setFailures] = useState<Record<string, { reservation: Reservation; message: string }>>({});
  const active = useActiveReservations({ lotId, origin });
  // The clock moves at each window edge and at the arrival time; nothing polls the server for a phase change.
  const queryClient = useQueryClient();
  const now = useEdgeClock(active.list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at, r.arrival_at]));
  // A reservation that leaves the active set (completed, cancelled, no-show) is a new history row: refetch the history.
  const ids = active.list.map((r) => r.id).join('|');
  const previousIds = useRef<string | null>(null);
  useEffect(() => {
    if (active.status !== 'success') return;
    const before = previousIds.current;
    previousIds.current = ids;
    if (before === null || before === '') return;
    const now = new Set(ids.split('|'));
    if (before.split('|').some((id) => !now.has(id))) void queryClient.invalidateQueries({ queryKey: reservationKeys.past });
  }, [ids, active.status, queryClient]);
  const dropFailure = (id: string) => setFailures((all) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== id)));
  const canReserve = active.status === 'success' && active.list.length > 0 && !active.list.some(blocksCreate);

  return (
    <div>
      <PageHeader
        title={t('title')}
        action={
          canReserve ? (
            <Link href="/reservations/new" className={`${buttonClass('outline')} h-10 px-4 text-sm`}>
              {t('newReservation')}
            </Link>
          ) : undefined
        }
      />
      {notice === 'vehicle_change_closed' ? (
        <div className="mb-4">
          <ReserveNotice tone="info" title={t('changeVehicleClosed')} />
        </div>
      ) : null}
      <div className="grid gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_320px] min-[1100px]:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          {cancelled.map((r) => (
            <CancelResult key={r.id} reservation={r} />
          ))}
          {Object.entries(failures).map(([id, failure]) => (
            <CancelFailure key={id} {...failure} onDismiss={() => dropFailure(id)} />
          ))}
          <ActiveSection
            active={active}
            now={now}
            onCancelled={(r) => {
              setCancelled((all) => [...all.filter((x) => x.id !== r.id), r]);
              dropFailure(r.id);
            }}
            onFailed={(reservation, message) => setFailures((all) => ({ ...all, [reservation.id]: { reservation, message } }))}
            onAttempt={dropFailure}
          />
          <HistorySection />
        </div>
        <QrColumn list={active.list} now={now} />
      </div>
    </div>
  );
}

function ActiveSection({
  active,
  now,
  onCancelled,
  onFailed,
  onAttempt,
}: {
  active: ReturnType<typeof useActiveReservations>;
  now: number;
  onCancelled: (cancelled: Reservation) => void;
  onFailed: (reservation: Reservation, message: string) => void;
  onAttempt: (id: string) => void;
}) {
  const t = useTranslations('reservations');
  const queryClient = useQueryClient();

  if (active.status === 'error') {
    return <SectionError error={active.error} onRetry={() => void queryClient.invalidateQueries({ queryKey: reservationKeys.active })} />;
  }
  if (active.status === 'pending') return <SectionSkeleton />;
  if (active.list.length === 0) {
    return (
      <section className="flex flex-col items-start gap-3 rounded-panel bg-surface p-5 shadow-sm">
        <h2 className="text-lg font-bold text-brand-navy">{t('none.title')}</h2>
        <Link href="/reservations/new" className={buttonClass('primary')}>
          {t('none.cta')}
        </Link>
      </section>
    );
  }
  return (
    <>
      {active.list.map((r) => (
        <ActiveReservationBlock
          key={r.id}
          reservation={r}
          now={now}
          actions={
            canChangeVehicle(r, now) || cancelOutcome(r, now) !== 'not_allowed' ? (
              <>
                {canChangeVehicle(r, now) ? (
                  <Link
                    href={`/reservations/${encodeURIComponent(r.id)}/vehicle`}
                    className={`${buttonClass('outline')} h-10 px-4 text-sm`}
                  >
                    {t('changeVehicle')}
                  </Link>
                ) : null}
                <CancelControl
                  reservation={r}
                  now={now}
                  onCancelled={onCancelled}
                  onFailed={(message) => onFailed(r, message)}
                  onAttempt={() => onAttempt(r.id)}
                />
              </>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

/** A cancel that failed, named by its reservation: the control may be gone by the time the driver reads it. */
function CancelFailure({ reservation, message, onDismiss }: { reservation: Reservation; message: string; onDismiss: () => void }) {
  const t = useTranslations('reservations');
  const locale = useLocale() as Locale;
  const when = `${formatDate(reservation.arrival_at, locale)}, ${formatClock(reservation.arrival_at, locale)}`;
  return (
    <ReserveNotice
      tone="danger"
      title={t('cancel.failed', { when, plate: reservation.vehicle.plate_display, message })}
      action={
        <Button variant="outline" className="h-10 px-4 text-sm" onClick={onDismiss}>
          {t('cancel.dismiss')}
        </Button>
      }
    />
  );
}

function HistorySection() {
  const t = useTranslations('reservations');
  const history = useInfiniteQuery({
    queryKey: reservationKeys.past,
    queryFn: ({ pageParam, signal }) => listReservations('past', { cursor: pageParam, signal }),
    // A null cursor is the first page; the API call leaves `cursor` out then.
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of the paged query can return one row on two pages: keep the first.
  const items = [...new Map((history.data?.pages ?? []).flatMap((p) => p.items).map((r) => [r.id, r] as const)).values()];

  let body: ReactNode;
  if (history.status === 'pending') body = <SectionSkeleton />;
  else if (history.status === 'error' && items.length === 0) {
    body = <SectionError error={history.error} onRetry={() => void history.refetch()} />;
  } else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('historyEmpty')}</p>;
  else {
    body = (
      <>
        {history.isFetchNextPageError ? <SectionError error={history.error} onRetry={() => void history.fetchNextPage()} /> : null}
        <HistoryTable
          items={items}
          hasMore={history.hasNextPage}
          loadingMore={history.isFetchingNextPage}
          onLoadMore={() => void history.fetchNextPage()}
        />
      </>
    );
  }
  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 className="mb-3 text-lg font-bold text-brand-navy">{t('history')}</h2>
      {body}
    </section>
  );
}

/** One QR card per active reservation that can show one, `checked_in` first (M3C-40). Sticky on wide screens. */
function QrColumn({ list, now }: { list: Reservation[]; now: number }) {
  const t = useTranslations('reservations');
  const locale = useLocale() as Locale;
  const withQr = list.filter(hasQr);
  if (withQr.length === 0) return null;
  return (
    <aside className="flex flex-col gap-4 max-[1099px]:order-first min-[1100px]:sticky min-[1100px]:top-4">
      {withQr.map((r) => (
        <section key={r.id} className="rounded-panel bg-surface p-5 shadow-sm">
          <h2 className="mb-3 text-lg font-bold text-brand-navy">
            {t('qrTitle')}{' '}
            {withQr.length > 1 ? (
              <span className="ml-2 text-sm font-semibold text-ink-muted">{formatDate(r.arrival_at, locale)}</span>
            ) : null}
          </h2>
          <QrPanel reservation={r} now={now} />
        </section>
      ))}
    </aside>
  );
}

function SectionSkeleton() {
  const t = useTranslations('reservations');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3 rounded-panel bg-surface p-5 shadow-sm">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function SectionError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useTranslations('reservations');
  const translate: Translator = useTranslations();
  return (
    <ReserveNotice
      tone="danger"
      title={t('loadError')}
      action={
        <Button variant="outline" className="h-10 px-4 text-sm" onClick={onRetry}>
          {t('retry')}
        </Button>
      }
    >
      {error instanceof ApiError ? translateError(translate, error) : translate('errors.fallback')}
    </ReserveNotice>
  );
}
