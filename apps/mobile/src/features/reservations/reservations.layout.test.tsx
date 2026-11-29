/**
 * Padding contract for every M3 client screen (M2B-52, M3C-26): the 16 dp gutter on both sides and nothing scrolling sideways at
 * 360x640 and 430x932, plus the four tabs fitting 360 dp. These read computed padding; the device pass is the real overflow check.
 */
import {
  listBody,
  quoteFixture,
  receiptFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
  successBody,
  userFixture,
  vehicleFixture,
} from '@mypark/contracts/fixtures';
import { screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { PixelRatio } from 'react-native';

import { SCREEN_GUTTER, tabBarStyle } from '@/design/layout';
import { LotHomeScreen } from '@/features/lot/LotHomeScreen';
import { ReceiptsScreen } from '@/features/payments/ReceiptsScreen';
import { TAB_ORDER } from '@/features/session/tabs';
import { connectivity } from '@/services/connectivity';
import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { SAVED_QR_KEY, savedQr } from '@/services/savedQr';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/store/auth';
import { countHorizontalScrolls, DEVICE_INSETS, LAYOUT_SIZES, renderAtSize, scrollPadding } from '@/testing/layout';
import { stubLotApi } from '@/testing/lot-api';
import { reply } from '@/testing/response';

import { ChangeVehicleScreen } from './ChangeVehicleScreen';
import { MyReservationsScreen } from './MyReservationsScreen';
import { PayScreen } from './pay/PayScreen';
import { ReservationDetailScreen } from './ReservationDetailScreen';
import { ReserveScreen } from './reserve/ReserveScreen';
import { SavedQrScreen } from './SavedQrScreen';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useNavigation: () => ({ setOptions: jest.fn() }),
  useFocusEffect: jest.fn(),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: () => ({ status: 'live', lastFrameAt: 0, spacesReady: true }) }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(async () => 0.5),
  setBrightnessAsync: jest.fn(async () => undefined),
  isUsingSystemBrightnessAsync: jest.fn(async () => false),
  restoreSystemBrightnessAsync: jest.fn(async () => undefined),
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

const request = jest.mocked(http.request);
const memory = (jest.requireMock('expo-secure-store') as { memory: Map<string, string> }).memory;
const page = (...items: unknown[]) => ({
  ...listBody(items as never[], 20),
  meta: { request_id: 'r', page: { limit: 20, next_cursor: null } },
});
const WINDOW_OPEN = Date.parse(reservationConfirmedFixture.hold_window.starts_at) + 60_000; // 10:46 a. m., inside the window
const PAY_NOW = Date.parse('2026-11-30T13:02:00Z'); // 8 minutes before the pending reservation's payment_due_at
const ID = reservationConfirmedFixture.id;
const LONG_SPACE = {
  ...reservationConfirmedFixture,
  space: {
    ...reservationConfirmedFixture.space!,
    code: 'E087E087EX',
    level: { code: 'N2', name: 'N'.repeat(40) },
    block: { code: 'A', name: 'B'.repeat(40) },
  },
};

/** Every endpoint these screens read, from the shared fixtures. Anything else fails the test loudly. */
function api(active: unknown[], one: unknown = reservationConfirmedFixture) {
  stubLotApi(request);
  const lot = request.getMockImplementation()!;
  request.mockImplementation(async (req: HttpRequest) => {
    const { path, query } = req;
    if (path === '/v1/reservations' && req.method === 'GET')
      return reply(200, query?.scope === 'active' ? page(...active) : page(reservationCompletedFixture));
    if (path === '/v1/reservations/quote') return reply(200, successBody(quoteFixture));
    if (path === '/v1/vehicles') return reply(200, listBody([vehicleFixture], 5));
    if (path === '/v1/payments') return reply(200, page(receiptFixture));
    if (path.endsWith('/qr')) return reply(200, successBody(reservationQrFixture));
    if (path.startsWith('/v1/reservations/')) {
      return reply(200, successBody(one));
    }
    return lot(req);
  });
}

type Screen = {
  name: string;
  ui: ReactElement;
  ready: () => Promise<unknown>;
  now?: number;
  setup?: () => void | Promise<void>;
  active?: unknown[];
  one?: unknown;
};

const driver = () =>
  useAuthStore.getState().setSession({ accessToken: 'a', user: { ...userFixture, role: 'driver' }, legalPending: false });

const SCREENS: Screen[] = [
  {
    name: 'Mis reservas (active)',
    ui: <MyReservationsScreen />,
    active: [reservationConfirmedFixture],
    now: WINDOW_OPEN,
    ready: () => screen.findByTestId('qr-drawing'),
  },
  {
    name: 'Mis reservas (offline)',
    ui: <MyReservationsScreen />,
    now: WINDOW_OPEN,
    setup: () => {
      connectivity.reportFailure();
      memory.set(SAVED_QR_KEY, JSON.stringify(savedQrPayloadFixture));
    },
    ready: () => screen.findByText('Muéstralo en la barrera de entrada'),
  },
  {
    name: 'Detalle with a 10-char space code and 40-char level and block names at font scale 1.3',
    ui: <ReservationDetailScreen id={ID} />,
    one: LONG_SPACE,
    now: WINDOW_OPEN,
    setup: () => void jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.3),
    ready: () => screen.findAllByText(/^Tu espacio: E087E087EX/),
  },
  { name: 'Reservar', ui: <ReserveScreen now={() => PAY_NOW} />, now: PAY_NOW, ready: () => screen.findByText('Fecha de llegada') },
  {
    name: 'Pagar',
    one: reservationPendingFixture,
    ui: <PayScreen id={reservationPendingFixture.id} now={() => PAY_NOW} />,
    now: PAY_NOW,
    ready: () => screen.findByText('Espacio apartado'),
  },
  {
    name: 'Detalle de la reserva',
    ui: <ReservationDetailScreen id={ID} />,
    now: WINDOW_OPEN,
    ready: () => screen.findByText('Reserva activa'),
  },
  {
    name: 'Cambiar vehículo',
    ui: <ChangeVehicleScreen id={ID} now={() => WINDOW_OPEN} />,
    now: WINDOW_OPEN,
    ready: () => screen.findByText('Guardar cambio'),
  },
  { name: 'Recibos', ui: <ReceiptsScreen />, ready: () => screen.findByText(/MP-00000123/) },
  {
    name: 'QR guardado',
    ui: <SavedQrScreen />,
    now: WINDOW_OPEN,
    setup: async () => {
      await tokenStorage.set('refresh-0', savedQrPayloadFixture.user_id);
      useAuthStore.getState().setStatus('restoreFailed');
      memory.set(SAVED_QR_KEY, JSON.stringify(savedQrPayloadFixture));
    },
    ready: () => screen.findByTestId('qr-drawing'),
  },
  {
    name: 'Inicio with the card',
    ui: <LotHomeScreen />,
    active: [reservationConfirmedFixture],
    now: WINDOW_OPEN,
    ready: () => screen.findByText('Ver QR'),
  },
  { name: 'Inicio with no reservation', ui: <LotHomeScreen />, ready: () => screen.findByText('Sin reserva activa') },
];

beforeEach(async () => {
  jest.clearAllMocks();
  request.mockReset();
  memory.clear();
  await savedQr.clear();
  connectivity.reportSuccess();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  driver();
});
afterEach(() => jest.restoreAllMocks());

describe('M3 screens at 360x640 and 430x932', () => {
  test.each(SCREENS)('$name keeps the 16 dp gutter and never scrolls sideways', async ({ ui, ready, now, setup, active, one }) => {
    if (now !== undefined) jest.spyOn(Date, 'now').mockReturnValue(now);
    api(active ?? [], one);
    await setup?.();
    for (const size of Object.keys(LAYOUT_SIZES) as (keyof typeof LAYOUT_SIZES)[]) {
      await renderAtSize(ui, size, { language: 'es-DO' });
      await ready();
      expect(scrollPadding().left).toBe(SCREEN_GUTTER);
      expect(scrollPadding().right).toBe(SCREEN_GUTTER);
      expect(countHorizontalScrolls()).toBe(0);
      await screen.unmount();
    }
  });
});

test('four tabs fit 360 dp at 48 dp or more each', () => {
  const style = tabBarStyle(DEVICE_INSETS);
  const inner = LAYOUT_SIZES.small.width - Number(style.paddingLeft) - Number(style.paddingRight);
  expect(TAB_ORDER).toHaveLength(4);
  expect(inner / TAB_ORDER.length).toBeGreaterThanOrEqual(48);
  expect(Number(style.height) - Number(style.paddingBottom)).toBeGreaterThanOrEqual(48);
});
