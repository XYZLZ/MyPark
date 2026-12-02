'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

export type ScannerState = 'unsupported' | 'idle' | 'starting' | 'scanning' | 'denied' | 'error';

type Detector = { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> };
type DetectorConstructor = new (options: { formats: string[] }) => Detector;

const SAMPLE_MS = 250;

const subscribeNever = () => () => {};
const supports = () =>
  typeof window !== 'undefined' && 'BarcodeDetector' in window && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * Reads QR codes from the rear camera with the browser's BarcodeDetector (D27). It feature-detects,
 * samples every 250 ms, refuses to start while `enabled` is false, and stops every track after the first code, on `stop()` and on unmount.
 * The scanned text goes to `onCode` and nowhere else.
 */
export function useBarcodeScanner({ onCode, enabled }: { onCode: (code: string) => void; enabled: boolean }): {
  state: ScannerState;
  start: () => void;
  stop: () => void;
  videoRef: RefObject<HTMLVideoElement | null>;
} {
  const supported = useSyncExternalStore(subscribeNever, supports, () => false);
  const [phase, setPhase] = useState<Exclude<ScannerState, 'unsupported'>>('idle');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Bumped on every stop, so a start that resolves late can tell it was cancelled.
  const runRef = useRef(0);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  });

  const release = useCallback(() => {
    runRef.current += 1;
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    release();
    setPhase((current) => (current === 'denied' || current === 'error' ? current : 'idle'));
  }, [release]);

  const start = useCallback(() => {
    if (!enabled || !supports() || streamRef.current) return;
    const run = ++runRef.current;
    setPhase('starting');
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch (error) {
        if (run !== runRef.current) return;
        const name = error instanceof DOMException ? error.name : '';
        setPhase(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error');
        return;
      }
      if (run !== runRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // The sampling below still works once the element plays; an autoplay refusal is not fatal.
        }
      }
      if (run !== runRef.current) return;
      const Detector = (window as unknown as { BarcodeDetector: DetectorConstructor }).BarcodeDetector;
      let detector: Detector;
      try {
        detector = new Detector({ formats: ['qr_code'] });
      } catch {
        // BarcodeDetector exists but cannot read QR codes here: close the camera and fall back to typing.
        release();
        setPhase('error');
        return;
      }
      let busy = false;
      timerRef.current = setInterval(() => {
        if (busy || !videoRef.current) return;
        busy = true;
        detector
          .detect(videoRef.current)
          .then((found) => {
            const value = found[0]?.rawValue;
            if (!value || run !== runRef.current) return;
            release();
            setPhase('idle');
            onCodeRef.current(value);
          })
          .catch(() => {})
          .finally(() => {
            busy = false;
          });
      }, SAMPLE_MS);
      setPhase('scanning');
    })();
  }, [enabled, release]);

  useEffect(() => release, [release]);

  return { state: supported ? phase : 'unsupported', start, stop, videoRef };
}
