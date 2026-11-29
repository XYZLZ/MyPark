/**
 * Padding contract for the two lot screens (M2B-52): the 16 dp gutter, the bottom inset left to the tab bar on Inicio,
 * nothing scrolling sideways, and the header clearing the notch. These read computed padding; the device pass is the
 * real overflow and clipping check.
 */
import { listBody, reservationConfirmedFixture, space, userFixture } from '@mypark/contracts/fixtures';
import { screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { WelcomeScreen } from '@/features/auth/WelcomeScreen';
import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { reply } from '@/testing/response';
import { countHorizontalScrolls, DEVICE_INSETS, LAYOUT_SIZES, renderAtSize, scrollPadding } from '@/testing/layout';
import { stubLotApi } from '@/testing/lot-api';

import { LotHomeScreen } from './LotHomeScreen';
import { LotMapScreen } from './LotMapScreen';
import { cellSize, MAP_CARD_PADDING, MAP_COLUMNS, MAP_GAP } from './map-layout';

const mockParams: { level?: string; space?: string } = {};
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: jest.fn(), Redirect: () => null, useLocalSearchParams: () => mockParams }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('@/features/lot/live/useLiveLot', () => ({
  useLiveLot: () => ({ status: 'live', lastFrameAt: 0, spacesReady: true }),
}));

beforeEach(() => {
  delete mockParams.level;
  delete mockParams.space;
  useAuthStore.setState({ status: 'signedOut', user: null });
  jest.mocked(http.request).mockReset();
  stubLotApi(jest.mocked(http.request));
});

const sizes = Object.keys(LAYOUT_SIZES) as (keyof typeof LAYOUT_SIZES)[];

test.each(sizes)('Welcome and Inicio at %s keep the 16 dp gutter and never scroll sideways', async (size) => {
  await renderAtSize(<WelcomeScreen />, size, { language: 'es-DO' });
  await screen.findByText('211');
  expect(scrollPadding()).toMatchObject({ left: 16, right: 16, bottom: 24 + DEVICE_INSETS.bottom });
  expect(countHorizontalScrolls()).toBe(0);

  await screen.unmount();
  await renderAtSize(<LotHomeScreen />, size, { language: 'es-DO' });
  await screen.findByText('211');
  expect(scrollPadding()).toMatchObject({ left: 16, right: 16, bottom: 24 }); // the tab bar owns the inset
  expect(countHorizontalScrolls()).toBe(0);
});

test('the scroll adds no inset of its own: all padding is explicit (no iOS double top inset)', async () => {
  await renderAtSize(<LotHomeScreen />, 'small', { language: 'es-DO' });
  expect(screen.getByTestId('screen-scroll').props.contentInsetAdjustmentBehavior).toBe('never');
});

test('Inicio shows the hero with the place and no tagline', async () => {
  await renderAtSize(<LotHomeScreen />, 'small', { language: 'es-DO' });
  expect(screen.getByText('Zona Colonial, Santo Domingo')).toBeOnTheScreen();
  expect(screen.queryByText('Mira cuántos espacios hay libres antes de llegar.')).toBeNull();
});

const headerPadding = () => {
  const style = StyleSheet.flatten(screen.getByTestId('wavy-header').props.style) ?? {};
  return { top: style.paddingTop, left: style.paddingLeft, right: style.paddingRight };
};

test('the header adds the top inset', async () => {
  await renderAtSize(<LotHomeScreen />, 'small', { language: 'es-DO' });
  expect(headerPadding().top).toBe(16 + 24);
});

test('the header keeps the gutter and adds the side insets, and the content below starts under it', async () => {
  await renderAtSize(<LotHomeScreen />, 'large', { language: 'es-DO', insets: { top: 0, bottom: 0, left: 8, right: 12 } });
  expect(headerPadding()).toEqual({ top: 16, left: 24, right: 28 });
  expect(scrollPadding()).toMatchObject({ top: 0, left: 24, right: 28 });
});

test.each(sizes)('the full map at %s keeps the gutter, never scrolls sideways and its cells fit the card', async (size) => {
  await renderAtSize(<LotMapScreen edge="tabBar" />, size, { language: 'es-DO' });
  await screen.findByTestId('space-E070', { includeHiddenElements: true });
  expect(scrollPadding()).toMatchObject({ left: 16, right: 16, bottom: 24 });
  expect(countHorizontalScrolls()).toBe(0);

  const width = LAYOUT_SIZES[size].width;
  const cell = StyleSheet.flatten(screen.getByTestId('space-E001', { includeHiddenElements: true }).props.style);
  expect(cell.width).toBe(cellSize(width));
  const cardInner = width - 2 * 16 - 2 * MAP_CARD_PADDING;
  expect(MAP_COLUMNS * cell.width + (MAP_COLUMNS - 1) * MAP_GAP).toBeLessThanOrEqual(cardInner);
  const grid = StyleSheet.flatten(screen.getByTestId('space-grid-A', { includeHiddenElements: true }).props.style);
  expect(grid.width).toBeLessThanOrEqual(cardInner);
});

test('cell size fits 7 columns at 360 dp', () => {
  const size = cellSize(360, 7);
  expect(size * 7 + 6 * MAP_GAP).toBeLessThanOrEqual(360 - 2 * 16 - 2 * 16);
});

test.each(sizes)('long codes and level names at %s wrap inside the frame and are never truncated', async (size) => {
  const longLevel = { code: 'N1', name: 'Nivel de visitantes con un nombre larguisimo', blocks: [{ code: 'A', name: 'Bloque de prueba con nombre largo' }] };
  const spaces = {
    levels: [longLevel],
    spaces: [space('E001', 'free', { level: 'N1', block: 'A' }), space('ZONA-ABCD1', 'free', { level: 'N1', block: 'A' })],
  };
  jest.mocked(http.request).mockReset();
  stubLotApi(jest.mocked(http.request), undefined, undefined, spaces);
  await renderAtSize(<LotMapScreen edge="tabBar" />, size, { language: 'es-DO' });
  const hidden = { includeHiddenElements: true } as const;
  await screen.findByTestId('space-ZONA-ABCD1', hidden);

  expect(countHorizontalScrolls()).toBe(0);
  expect(screen.getByRole('tab', { name: 'Nivel de visitantes con un nombre larguisimo · E001–ZONA-ABCD1' })).toBeOnTheScreen();
  // The code is inside a cell of the fixed cell width, and its text has no line limit: it wraps instead of truncating.
  const cell = screen.getByTestId('space-ZONA-ABCD1', hidden);
  expect(StyleSheet.flatten(cell.props.style).width).toBe(cellSize(LAYOUT_SIZES[size].width));
  const code = within(cell).getByText('ZONA-ABCD1', hidden);
  expect(code.props.numberOfLines).toBeUndefined();
  expect(screen.getByText(/Nivel de visitantes con un nombre larguisimo · E001–ZONA-ABCD1/)).toBeOnTheScreen();
});

test('the full map before login adds the bottom inset itself', async () => {
  await renderAtSize(<LotMapScreen edge="screen" />, 'small', { language: 'es-DO' });
  expect(scrollPadding()).toMatchObject({ bottom: 24 + DEVICE_INSETS.bottom });
});

test.each(sizes)('the map with a reserved bay, the own-space ring and a 10-char code fits at %s', async (size) => {
  const longLevel = { code: 'N1', name: 'Nivel 1', blocks: [{ code: 'A', name: 'Bloque A' }] };
  const spaces = {
    levels: [longLevel],
    spaces: [space('E001', 'free', { level: 'N1', block: 'A', reserved: true }), space('ZONA-ABCD1', 'free', { level: 'N1', block: 'A' })],
  };
  // The text line names only an assigned space, so the driver holds the long-coded one.
  useAuthStore.setState({ status: 'signedIn', user: { ...userFixture, role: 'driver' } } as never);
  const held = { ...reservationConfirmedFixture, space: { ...reservationConfirmedFixture.space, code: 'ZONA-ABCD1', level: { code: 'N1', name: 'Nivel 1' } } };
  jest.mocked(http.request).mockReset();
  stubLotApi(jest.mocked(http.request), undefined, undefined, spaces);
  const lots = jest.mocked(http.request).getMockImplementation()!;
  jest.mocked(http.request).mockImplementation(async (req) => (req.path === '/v1/reservations' ? reply(200, listBody([held] as never[], 5)) : lots(req)));
  await renderAtSize(<LotMapScreen edge="tabBar" />, size, { language: 'es-DO' });
  const hidden = { includeHiddenElements: true } as const;
  await screen.findByTestId('space-ZONA-ABCD1', hidden);

  expect(countHorizontalScrolls()).toBe(0);
  expect(screen.getByTestId('shape-reserved', hidden)).toBeTruthy();
  const cell = screen.getByTestId('space-ZONA-ABCD1', hidden);
  expect(within(cell).getByTestId('yours-mark', hidden)).toBeTruthy();
  expect(StyleSheet.flatten(cell.props.style).width).toBe(cellSize(LAYOUT_SIZES[size].width));
  expect(await screen.findByText('Tu espacio: ZONA-ABCD1')).toBeOnTheScreen();
});
