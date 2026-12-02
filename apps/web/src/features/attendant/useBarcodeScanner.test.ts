import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useBarcodeScanner } from './useBarcodeScanner';

const track = { stop: vi.fn() };
const stream = { getTracks: () => [track] } as unknown as MediaStream;
let detect: ReturnType<typeof vi.fn>;

function install(getUserMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(getUserMedia) }, configurable: true });
  vi.stubGlobal(
    'BarcodeDetector',
    class {
      detect = detect;
    },
  );
}

function video() {
  const el = document.createElement('video');
  el.play = vi.fn().mockResolvedValue(undefined);
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
  detect = vi.fn().mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('useBarcodeScanner', () => {
  test('is unsupported without BarcodeDetector', () => {
    const { result } = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    expect(result.current.state).toBe('unsupported');
  });

  test('stops the camera tracks after the first code and reports it once', async () => {
    install(async () => stream);
    const onCode = vi.fn();
    const { result } = renderHook(() => useBarcodeScanner({ onCode, enabled: true }));
    result.current.videoRef.current = video();
    expect(result.current.state).toBe('idle');

    await act(async () => result.current.start());
    expect(result.current.state).toBe('scanning');

    detect.mockResolvedValue([{ rawValue: 'MPPASS:ABCDEFGHJKMNPQRS' }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onCode).toHaveBeenCalledTimes(1);
    expect(onCode).toHaveBeenCalledWith('MPPASS:ABCDEFGHJKMNPQRS');
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onCode).toHaveBeenCalledTimes(1);
  });

  test('stops the camera tracks on unmount', async () => {
    install(async () => stream);
    const { result, unmount } = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    result.current.videoRef.current = video();
    await act(async () => result.current.start());
    track.stop.mockClear();
    unmount();
    expect(track.stop).toHaveBeenCalled();
  });

  test('a refused permission is denied, any other failure is an error', async () => {
    install(async () => {
      throw new DOMException('no', 'NotAllowedError');
    });
    const { result } = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    await act(async () => result.current.start());
    expect(result.current.state).toBe('denied');

    install(async () => {
      throw new DOMException('none', 'NotFoundError');
    });
    const second = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    await act(async () => second.result.current.start());
    expect(second.result.current.state).toBe('error');
  });

  test('a detector that cannot be built closes the camera and reports an error', async () => {
    install(async () => stream);
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        constructor() {
          throw new TypeError('qr_code unsupported');
        }
      },
    );
    const { result } = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    result.current.videoRef.current = video();
    track.stop.mockClear();
    await act(async () => result.current.start());
    expect(result.current.state).toBe('error');
    expect(track.stop).toHaveBeenCalled();
  });

  test('stopping while the camera is still opening releases the late stream', async () => {
    let grant!: (value: MediaStream) => void;
    install(() => new Promise<MediaStream>((resolve) => (grant = resolve)));
    const { result } = renderHook(() => useBarcodeScanner({ onCode: vi.fn(), enabled: true }));
    result.current.videoRef.current = video();
    track.stop.mockClear();
    await act(async () => result.current.start());
    expect(result.current.state).toBe('starting');
    act(() => result.current.stop());
    await act(async () => grant(stream));
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
  });
});
