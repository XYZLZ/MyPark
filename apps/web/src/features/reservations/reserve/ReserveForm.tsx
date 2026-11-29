'use client';

import {
  type ApiError,
  arrivalBounds,
  blockedUntilDetailsSchema,
  blocksCreate,
  defaultArrival,
  orderActive,
  suggestNoSpaceArrival,
  toArrivalIso,
  type Quote,
} from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, buttonClass } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useRouter } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { fetchVehicles, VEHICLES_QUERY_KEY } from '@/features/vehicles/api';
import { createReservation, listReservations } from '../api';
import { reservationKeys } from '../keys';
import { ArrivalPicker } from './ArrivalPicker';
import { QuoteSummary } from './QuoteSummary';
import { ReserveBlocked } from './ReserveBlocked';
import { asApiError, isAccessibleRefusal, isBlockingRefusal, refusalNotice } from './reserve-errors';
import { ReserveNotice } from './ReserveNotice';
import { ReserveSteps } from './ReserveSteps';
import { useQuote } from './useQuote';
import { VehicleChoice } from './VehicleChoice';

const CARD = 'rounded-panel bg-surface p-5 shadow-sm';

type ActivePage = Awaited<ReturnType<typeof listReservations>>;

/** Reserve, step 1: arrival, vehicle and fee. Creating the reservation moves the driver to step 2 (M3C-2). */
export function ReserveForm({ lotId, now = Date.now }: { lotId: string; now?: () => number }) {
  const t = useTranslations('reserve');
  const translate: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const queryClient = useQueryClient();

  const [clock, setClock] = useState(() => now());
  const [picked, setPicked] = useState(() => defaultArrival(clock));
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [accessible, setAccessible] = useState(false);
  const accessibleErrorId = useId();
  const [pastNote, setPastNote] = useState(false);
  const [handledPast, setHandledPast] = useState<ApiError | null>(null);
  const refreshed = useRef(false);
  const leaving = useRef(false);

  const vehicles = useQuery({ queryKey: VEHICLES_QUERY_KEY, queryFn: fetchVehicles });
  const active = useQuery({
    queryKey: reservationKeys.active,
    queryFn: ({ signal }) => listReservations('active', { signal }),
    select: (page) => orderActive(page.items),
    refetchOnMount: 'always',
  });

  const items = vehicles.data?.items ?? [];
  const vehicle = items.find((v) => v.id === vehicleId) ?? items[0] ?? null;
  const input = vehicle ? { lotId, arrivalIso: toArrivalIso(picked), vehicleId: vehicle.id } : null;
  const { quote, error: quoteError, pending } = useQuote(input);

  const blocker = (active.data ?? []).find(blocksCreate) ?? null;

  /** Side effects of a refusal (design 5.6). Safe to run for both the quote and the create. */
  function react(error: ApiError) {
    if (error.code === 'reservation.active_exists') void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
    if (error.code === 'vehicle.not_found') void queryClient.invalidateQueries({ queryKey: VEHICLES_QUERY_KEY });
    if (error.code === 'lot.not_found' && !refreshed.current) {
      refreshed.current = true;
      router.refresh();
    }
  }

  function moveToEarliest() {
    const at = now();
    setClock(at);
    setPicked(arrivalBounds(at).earliest);
    setPastNote(true);
  }

  const create = useMutation({
    mutationFn: (body: { quote: Quote; vehicleId: string; accessible: boolean }) =>
      createReservation({
        lot_id: lotId,
        vehicle_id: body.vehicleId,
        arrival_at: toArrivalIso(Date.parse(body.quote.arrival_at)),
        accessible: body.accessible,
      }),
    onSuccess: (reservation) => {
      leaving.current = true;
      queryClient.setQueryData(reservationKeys.one(reservation.id), reservation);
      // The raw `{items, page}` of the list, as the list query stores it (ruling C6).
      queryClient.setQueryData<ActivePage>(reservationKeys.active, (prev) => ({
        items: [reservation, ...(prev?.items ?? []).filter((r) => r.id !== reservation.id)],
        page: prev?.page ?? { limit: 5, next_cursor: null },
      }));
      router.push(`/reservations/${reservation.id}/pay` as Parameters<typeof router.push>[0]);
    },
    onError: (error) => {
      const known = asApiError(error);
      if (!known) return;
      react(known);
      if (known.code === 'reservation.arrival_in_past') moveToEarliest();
    },
  });

  // An arrival in the past from the quote moves the picker once per error (adjusting state while rendering).
  if (quoteError && quoteError.code === 'reservation.arrival_in_past' && quoteError !== handledPast) {
    setHandledPast(quoteError);
    moveToEarliest();
  }

  useEffect(() => {
    if (quoteError) react(quoteError);
    // `react` only reads refs and stable handles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteError]);

  const pendingId = blocker?.status === 'pending_payment' ? blocker.id : null;
  useEffect(() => {
    if (pendingId && !leaving.current) router.replace(`/reservations/${pendingId}/pay` as Parameters<typeof router.replace>[0]);
  }, [pendingId, router]);

  const createError = asApiError(create.error);
  const failure = createError?.code === 'reservation.arrival_in_past' ? quoteError : (createError ?? quoteError);

  function change(next: () => void) {
    create.reset();
    setPastNote(false);
    next();
  }

  const heading = <PageHeader title={t('title')} action={<ReserveSteps current="arrival" />} />;

  // Blocked by no-shows replaces the whole step (either call can say so).
  if (failure?.code === 'reservation.blocked_no_shows') {
    const details = blockedUntilDetailsSchema.safeParse(failure.details);
    return (
      <div>
        {heading}
        <ReserveBlocked blockedUntil={details.success ? details.data.blocked_until : null} />
      </div>
    );
  }

  if (vehicles.isPending || active.isPending) {
    return (
      <div>
        {heading}
        <div role="status" aria-label={t('quote.loading')} className="flex flex-col gap-3 rounded-panel bg-surface p-5">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      </div>
    );
  }

  if (blocker?.status === 'pending_payment') {
    return (
      <div>
        {heading}
        <p role="status" className="rounded-panel bg-surface p-5 text-ink">
          {t('resume')}
        </p>
      </div>
    );
  }

  if (blocker) {
    const when = `${formatDate(blocker.arrival_at, locale)}, ${formatClock(blocker.arrival_at, locale)}`;
    return (
      <div>
        {heading}
        <ReserveNotice
          tone="info"
          title={t('activeExists')}
          action={
            <Link href="/reservations" className={`${buttonClass('primary')} h-10 px-4 text-sm`}>
              {t('activeLink')}
            </Link>
          }
        >
          {t('activeBody', { when, plate: blocker.vehicle.plate_display })}
        </ReserveNotice>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div>
        {heading}
        <ReserveNotice
          tone="info"
          title={t('vehicle.none')}
          action={
            <Link href="/vehicles/new" className={`${buttonClass('primary')} h-10 px-4 text-sm`}>
              {t('vehicle.add')}
            </Link>
          }
        >
          {t('vehicle.noneBody')}
        </ReserveNotice>
      </div>
    );
  }

  const shown = quote ? Date.parse(quote.arrival_at) : picked;
  const adjusted = quote !== null && shown !== picked;
  const blocked = isBlockingRefusal(createError);
  const noAccessible = isAccessibleRefusal(failure);
  const refusal = failure && !noAccessible ? refusalNotice(failure, t, translate) : null;

  return (
    <div>
      {heading}
      <form
        aria-label={t('step1.title')}
        onSubmit={(event) => {
          event.preventDefault();
          if (quote && vehicle && !blocked && !create.isPending) create.mutate({ quote, vehicleId: vehicle.id, accessible });
        }}
        className="grid gap-4 md:grid-cols-2 md:items-start"
      >
        <div className="flex min-w-0 flex-col gap-4">
          <section className={CARD}>
            <h2 className="mb-3 text-lg font-bold text-brand-navy">{t('when')}</h2>
            <ArrivalPicker now={clock} value={shown} onChange={(at) => change(() => setPicked(at))} />
            {pastNote ? <p className="mt-3 text-sm text-ink-muted">{t('arrivalInPast')}</p> : null}
          </section>
          <section className={CARD}>
            <VehicleChoice vehicles={items} value={vehicle!.id} onChange={(id) => change(() => setVehicleId(id))} />
          </section>
          <section className={CARD}>
            <Checkbox
              label={t('accessible')}
              checked={accessible}
              onChange={(event) => change(() => setAccessible(event.target.checked))}
              aria-describedby={noAccessible ? accessibleErrorId : undefined}
              aria-invalid={noAccessible || undefined}
            />
            {noAccessible && failure ? (
              <p id={accessibleErrorId} role="alert" className="mt-1 flex gap-2 text-sm font-semibold text-danger">
                <span aria-hidden="true">!</span>
                {translateError(translate, failure)}
              </p>
            ) : null}
          </section>
        </div>

        <section className={`${CARD} flex min-w-0 flex-col gap-4`}>
          <h2 className="text-lg font-bold text-brand-navy">{t('summary')}</h2>
          <QuoteSummary quote={quote} pending={pending} adjusted={adjusted} />
          {failure && refusal && failure.code !== 'reservation.arrival_in_past' ? (
            <ReserveNotice
              tone={refusal.tone}
              title={refusal.title}
              action={
                failure.code === 'reservation.no_space_now' ? (
                  <Button variant="outline" className="h-10 px-4 text-sm" onClick={() => change(() => setPicked(suggestNoSpaceArrival(now())))}>
                    {t('noSpaceNow.action', { time: formatClockAt(suggestNoSpaceArrival(now()), locale) })}
                  </Button>
                ) : null
              }
            >
              {refusal.body}
            </ReserveNotice>
          ) : null}
          <Button type="submit" disabled={!quote || blocked} loading={create.isPending} loadingLabel={t('continue')}>
            {t('continue')}
          </Button>
        </section>
      </form>
    </div>
  );
}
