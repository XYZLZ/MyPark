'use client';

import { ApiError, type AttendantMe, type AttendantPass, type PassScanResult } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Plate } from '@/components/ui/Plate';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { attendantKeys, checkInPass, checkOutPass, getAttendantMe, scanPass } from './api';
import { ManualCodeForm } from './ManualCodeForm';
import { useBarcodeScanner } from './useBarcodeScanner';

type Action = 'check_in' | 'check_out';
type RefusalOutcome = Exclude<PassScanResult['outcome'], 'ok'>;

type View =
  | { kind: 'none' }
  | { kind: 'ready'; pass: AttendantPass; action: Action }
  | { kind: 'refused'; outcome: RefusalOutcome; pass: AttendantPass | null }
  | { kind: 'done'; text: string };

const NONE: View = { kind: 'none' };

/** The desk (design §7.7): scan or type a pass code, see the pass, register the entry or the exit. */
export function CheckInScreen({ me }: { me: AttendantMe }) {
  const t = useTranslations('attendant');
  const tAll = useTranslations();
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>(NONE);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // The server rendered `me`; every action asks for the counts again.
  const { data } = useQuery({ queryKey: attendantKeys.me, queryFn: ({ signal }) => getAttendantMe(signal), initialData: me });
  const place = data ?? me;
  const refreshCounts = () => queryClient.invalidateQueries({ queryKey: attendantKeys.me });

  const statusLabel = (status: string) => (t.has(`status.${status}`) ? t(`status.${status}`) : status);
  const showError = (failure: unknown) =>
    setError(translateError(tAll as Translator, failure instanceof ApiError ? failure : new ApiError({ code: 'client.network', message: 'failed' })));

  /** Runs one request at a time; false when another one was still going and this call did nothing. */
  async function run(task: () => Promise<void>): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await task();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    return true;
  }

  const { state: camera, start: startCamera, stop: stopCamera, videoRef } = useBarcodeScanner({ onCode: (code) => void handleCode(code), enabled: !busy });

  /** True when the code got an answer (a pass or a refusal), false when it was ignored or the request failed. */
  async function handleCode(code: string): Promise<boolean> {
    let answered = false;
    await run(async () => {
      try {
        const result = await scanPass(code);
        answered = true;
        if (result.outcome === 'ok' && result.pass && result.next_action) {
          setView({ kind: 'ready', pass: result.pass, action: result.next_action });
        } else {
          setView({ kind: 'refused', outcome: result.outcome === 'ok' ? 'unknown' : result.outcome, pass: result.pass });
        }
      } catch (failure) {
        setView(NONE);
        showError(failure);
      }
    });
    return answered;
  }

  function handleAction(pass: AttendantPass, action: Action) {
    return run(async () => {
      try {
        const updated = await (action === 'check_in' ? checkInPass : checkOutPass)(pass.id);
        setView({ kind: 'done', text: t(action === 'check_in' ? 'done.checkedIn' : 'done.checkedOut', { plate: updated.plate_display }) });
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 409 && failure.code === 'overflow_pass.invalid_state') {
          // Someone else moved the pass: show where it stands instead of the action.
          const status = failure.details.status;
          setView(NONE);
          setError(typeof status === 'string' && t.has(`status.${status}`) ? t('conflict', { status: statusLabel(status) }) : t('conflictUnknown'));
        } else {
          showError(failure);
        }
      }
      void refreshCounts();
    });
  }

  // After a scan the action is the next thing to press; after anything else the next scan is.
  const kind = view.kind;
  useEffect(() => {
    if (kind === 'ready') actionRef.current?.focus();
    else if (kind === 'refused' || kind === 'done') inputRef.current?.focus();
  }, [kind]);
  // A failed scan or a 409 leaves no other control to land on, so the alert takes focus.
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const message =
    view.kind === 'done'
      ? view.text
      : view.kind === 'refused'
        ? t(`outcome.${view.outcome}`)
        : view.kind === 'ready'
          ? t('ready', { plate: view.pass.plate_display, status: statusLabel(view.pass.status) })
          : '';
  const shownPass = view.kind === 'ready' || view.kind === 'refused' ? view.pass : null;

  const cameraOn = camera === 'starting' || camera === 'scanning';

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <h1 className="text-xl font-extrabold text-balance break-words text-ink">
        {t('summary', { place: place.place.name, inside: place.place.inside, capacity: place.place.capacity })}
      </h1>

      {error ? <Banner ref={errorRef} tone="error">{error}</Banner> : null}

      <section aria-labelledby="attendant-scan" className="flex min-w-0 flex-col gap-3">
        <h2 id="attendant-scan" className="text-lg font-bold">
          {t('scan.title')}
        </h2>
        {camera === 'unsupported' ? (
          <p className="text-sm text-ink-muted">{t('scan.unsupported')}</p>
        ) : (
          <>
            <Button
              variant={cameraOn ? 'outline' : 'primary'}
              onClick={cameraOn ? stopCamera : startCamera}
              disabled={busy && !cameraOn}
              className="self-start"
            >
              {cameraOn ? t('scan.stop') : t('scan.start')}
            </Button>
            <video
              ref={videoRef}
              aria-hidden="true"
              muted
              playsInline
              className={`aspect-[4/3] w-full max-w-full rounded-control bg-ink object-cover ${cameraOn ? '' : 'hidden'}`}
            />
            {camera === 'starting' ? <p className="text-sm text-ink-muted">{t('scan.starting')}</p> : null}
            {camera === 'scanning' ? <p className="text-sm text-ink-muted">{t('scan.scanning')}</p> : null}
            {camera === 'denied' || camera === 'error' ? (
              <p role="status" className="text-sm font-medium text-ink">
                {t(`scan.${camera}`)}
              </p>
            ) : null}
          </>
        )}
      </section>

      <section aria-labelledby="attendant-manual" className="flex min-w-0 flex-col gap-3">
        <h2 id="attendant-manual" className="text-lg font-bold">
          {t('manual.title')}
        </h2>
        <ManualCodeForm onSubmit={handleCode} busy={busy} inputRef={inputRef} />
      </section>

      <div role="status" className="min-w-0 break-words text-base font-semibold text-ink">
        {message}
      </div>

      {shownPass ? (
        <section aria-label={t('result.title')} className="flex min-w-0 flex-col items-start gap-3 rounded-control border border-hairline bg-surface p-4">
          <Plate value={shownPass.plate_display} />
          <p className="text-sm text-ink-muted">{t('result.status', { status: statusLabel(shownPass.status) })}</p>
          {view.kind === 'ready' ? (
            <Button ref={actionRef} loading={busy} loadingLabel={t('action.working')} onClick={() => void handleAction(view.pass, view.action)}>
              {t(view.action === 'check_in' ? 'action.checkIn' : 'action.checkOut')}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
