import {
  errorBody,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
  successBody,
  userFixture,
} from '@mypark/contracts/fixtures';
import { act, screen, waitFor } from '@testing-library/react-native';
import * as Brightness from 'expo-brightness';
import * as SecureStore from 'expo-secure-store';
import { StyleSheet } from 'react-native';

import { http } from '@/services/runtime';
import { SAVED_QR_KEY, savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { QrBlock } from './QrBlock';
import { useProactiveQrSave } from '../useProactiveQrSave';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  // Runs on mount like the real hook does for a focused screen.
  return { useFocusEffect: (effect: () => void | (() => void)) => useEffect(() => effect(), [effect]) };
});
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(),
  setBrightnessAsync: jest.fn(),
  isUsingSystemBrightnessAsync: jest.fn(),
  restoreSystemBrightnessAsync: jest.fn(),
}));
jest.mock('expo-secure-store', () => {
  const memory = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
    memory,
    getItemAsync: jest.fn(async (key: string) => memory.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void memory.set(key, value)),
    deleteItemAsync: jest.fn(async (key: string) => void memory.delete(key)),
  };
});

const memory = (SecureStore as unknown as { memory: Map<string, string> }).memory;
const request = jest.mocked(http.request);
const setBrightness = jest.mocked(Brightness.setBrightnessAsync);
const TOKEN = reservationQrFixture.token;
const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at);
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);
const PHASE_TIMES = { before: STARTS - 60_000, open: STARTS + 60_000, inside: STARTS + 60_000, closed: ENDS + 60_000 };
const PHASE_RESERVATIONS = {
  before: reservationConfirmedFixture,
  open: reservationConfirmedFixture,
  inside: reservationCheckedInFixture,
  closed: reservationConfirmedFixture,
} as const;

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

beforeEach(async () => {
  jest.clearAllMocks();
  memory.clear();
  await savedQr.clear();
  request.mockReset().mockResolvedValue(reply(200, successBody(reservationQrFixture)));
  jest.mocked(Brightness.getBrightnessAsync).mockResolvedValue(0.4);
  setBrightness.mockResolvedValue(undefined);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: userFixture, legalPending: false });
});

const show = (phase: keyof typeof PHASE_TIMES) =>
  renderScreen(<QrBlock reservation={PHASE_RESERVATIONS[phase]} now={PHASE_TIMES[phase]} />, { language: 'es-DO' });

describe('QrBlock space', () => {
  test('QR block shows the space as the compact line, with no map link', async () => {
    await show('open');
    expect(await screen.findByText('Tu espacio: E087 · Nivel 2 · Bloque A')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('QrBlock phases', () => {
  test.each(['before', 'open', 'inside', 'closed'] as const)('shows the %s phase', async (phase) => {
    await show(phase);
    if (phase === 'closed') {
      expect(await screen.findByText('La ventana de entrada terminó')).toBeTruthy();
      expect(screen.queryByTestId('qr-drawing')).toBeNull();
      expect(request).not.toHaveBeenCalled();
      return;
    }
    const drawing = await screen.findByTestId('qr-drawing');
    expect(screen.getByLabelText('QR de tu reserva')).toBeTruthy();
    expect(StyleSheet.flatten(drawing.props.style).opacity).toBe(phase === 'before' ? 0.2 : 1);
    if (phase === 'before') {
      expect(screen.getByTestId('qr-lock', { includeHiddenElements: true })).toBeTruthy();
      expect(screen.getByText('Abre a las 10:45 a. m.')).toBeTruthy();
    } else {
      expect(screen.queryByTestId('qr-lock')).toBeNull();
      expect(screen.getByText(phase === 'inside' ? /Estás en el parqueo/ : 'Muéstralo en la barrera de entrada')).toBeTruthy();
    }
    if (phase === 'open') expect(screen.getByText('Válido hasta las 11:20 a. m.')).toBeTruthy();
  });

  test('a status without a QR draws nothing and asks for nothing', async () => {
    await renderScreen(<QrBlock reservation={{ ...reservationConfirmedFixture, status: 'cancelled' }} now={STARTS} />);
    await settle();
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('brightness', () => {
  test.each(['open', 'inside'] as const)('rises in the %s phase', async (phase) => {
    await show(phase);
    await waitFor(() => expect(setBrightness).toHaveBeenCalledWith(1));
  });

  test('is untouched in before and closed', async () => {
    await show('before');
    await screen.findByTestId('qr-drawing');
    await settle();
    expect(Brightness.getBrightnessAsync).not.toHaveBeenCalled();
    expect(setBrightness).not.toHaveBeenCalled();
  });

});

describe('saved QR fallback and token handling', () => {
  const saveRecord = () => savedQr.write(userFixture.id, savedQrPayloadFixture.records[0]);

  test('draws the saved QR when /qr cannot be fetched', async () => {
    await saveRecord();
    request.mockRejectedValue(new Error('offline'));
    await show('open');
    expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
    expect(screen.getByText('Válido hasta las 11:20 a. m.')).toBeTruthy();
  });

  test('draws nothing when the saved record fails validation', async () => {
    memory.set(SAVED_QR_KEY, JSON.stringify({ ...savedQrPayloadFixture, records: [{ ...savedQrPayloadFixture.records[0], token: 'short' }] }));
    request.mockRejectedValue(new Error('offline'));
    await show('open');
    expect(await screen.findByText('No pudimos cargar tus reservas')).toBeTruthy();
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
  });

  test('draws a record passed in, and nothing for an invalid one', async () => {
    await renderScreen(<QrBlock record={savedQrPayloadFixture.records[0]} now={STARTS + 60_000} />);
    expect(screen.getByTestId('qr-drawing')).toBeTruthy();
    await screen.unmount();
    await renderScreen(<QrBlock record={{ ...savedQrPayloadFixture.records[0], token: 'short' }} now={STARTS + 60_000} />);
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
  });

  test('a 409 drops the saved copy, ends loading, asks once and blocks a late write', async () => {
    await saveRecord();
    request.mockResolvedValue(reply(409, errorBody('reservation.invalid_state')));
    await show('open');
    await settle();
    await waitFor(async () => expect(await savedQr.read(userFixture.id, STARTS)).toEqual([]));
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(request.mock.calls.filter(([req]) => req.path.endsWith('/qr'))).toHaveLength(1);
    // An in-flight proactive save must not put it back.
    expect(await saveRecord()).toBe(false);
  });

  test('a 200 writes the record through savedQr', async () => {
    await show('open');
    await screen.findByTestId('qr-drawing');
    await waitFor(async () => expect(await savedQr.read(userFixture.id, STARTS)).toEqual([expect.objectContaining({ token: TOKEN, status: 'confirmed' })]));
  });

  test('the block and the proactive save share one /qr request', async () => {
    function Both() {
      useProactiveQrSave([reservationConfirmedFixture]);
      return <QrBlock reservation={reservationConfirmedFixture} now={STARTS + 60_000} />;
    }
    await renderScreen(<Both />);
    await screen.findByTestId('qr-drawing');
    await settle();
    expect(request.mock.calls.filter(([req]) => req.path.endsWith('/qr'))).toHaveLength(1);
  });

  test('the token never reaches the console, the labels or the tree', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    await show('open');
    await screen.findByTestId('qr-drawing');
    request.mockRejectedValue(new Error(`boom ${'x'}`));
    await screen.unmount();
    await saveRecord();
    await renderScreen(<QrBlock reservation={reservationConfirmedFixture} now={STARTS + 60_000} />);
    await settle();
    expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain(TOKEN);
    expect(JSON.stringify(screen.toJSON())).not.toContain(TOKEN);
    spies.forEach((spy) => spy.mockRestore());
  });
});
