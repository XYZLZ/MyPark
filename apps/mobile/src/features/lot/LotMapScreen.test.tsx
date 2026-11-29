import { listBody, reservationAssigningFixture, reservationConfirmedFixture, spacesFixture, userFixture } from '@mypark/contracts/fixtures';
import { useState } from 'react';
import { Pressable } from 'react-native';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { reply } from '@/testing/response';
import { renderScreen } from '@/testing/render';
import { stubLotApi } from '@/testing/lot-api';

import { LotMapScreen } from './LotMapScreen';

const mockParams: { level?: string | string[]; space?: string | string[] } = {};
jest.mock('expo-router', () => ({ useLocalSearchParams: () => mockParams }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('@/features/lot/live/useLiveLot', () => ({
  useLiveLot: () => ({ status: 'live', lastFrameAt: 0, spacesReady: true }),
}));

const hidden = { includeHiddenElements: true } as const;

beforeEach(() => {
  delete mockParams.level;
  delete mockParams.space;
  useAuthStore.setState({ status: 'signedOut', user: null });
  jest.mocked(http.request).mockReset();
  stubLotApi(jest.mocked(http.request));
});

const cellCodes = () =>
  screen.getAllByTestId(/^space-E\d{3}$/, hidden).map((node) => String(node.props.testID).slice('space-'.length));

test('the full map starts on Nivel 1 with its two blocks, every code in server order', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await screen.findByTestId('space-E070', hidden);
  const codes = cellCodes();
  expect(codes).toHaveLength(70);
  expect(codes[0]).toBe('E001');
  expect(codes).toEqual([...codes].sort());
  expect(screen.getByText('Bloque A · E001–E035')).toBeOnTheScreen();
  expect(screen.getByText('Bloque B · E036–E070')).toBeOnTheScreen();
  expect(within(screen.getByTestId('space-grid-A', hidden)).getAllByTestId(/^space-E/, hidden)).toHaveLength(35);
  for (const code of ['E001', 'E035', 'E070']) expect(within(screen.getByTestId(`space-${code}`, hidden)).getByText(code, hidden)).toBeTruthy();
});

test('the full map shows level tabs and switching changes the blocks', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByRole('tab', { name: 'Nivel 1 · E001–E070' })).toBeOnTheScreen();
  expect(screen.getAllByRole('tab')).toHaveLength(4);

  await fireEvent.press(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }));

  expect(screen.getByText('Bloque A · E071–E105')).toBeOnTheScreen();
  expect(screen.getByText('Bloque B · E106–E140')).toBeOnTheScreen();
  expect(screen.queryByTestId('space-E001', hidden)).toBeNull();
  expect(cellCodes()).toHaveLength(70);
  expect(cellCodes()[0]).toBe('E071');
  expect(screen.getByText('Nivel 2: 70 libres de 70')).toBeOnTheScreen();
});

test('the tab exposes selected state to screen readers', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  const first = await screen.findByRole('tab', { name: 'Nivel 1 · E001–E070' });
  expect(first.props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }).props.accessibilityState).toMatchObject({ selected: false });

  await fireEvent.press(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }));

  expect(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }).props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByRole('tab', { name: 'Nivel 1 · E001–E070' }).props.accessibilityState).toMatchObject({ selected: false });
});

test('it shows the status and the freshness line but no count (PF19)', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Abierto')).toBeOnTheScreen();
  expect(screen.getByText(/En tiempo real/)).toBeOnTheScreen();
  expect(screen.queryByText('211')).toBeNull();
});

test('an accessible space shows the access mark; the legend lists Accesible', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await screen.findByTestId('space-E001', hidden);
  // E001 and E041 are the accessible spaces of Nivel 1; E002 is a standard one.
  expect(within(screen.getByTestId('space-E001', hidden)).getByTestId('access-mark', hidden)).toBeTruthy();
  expect(within(screen.getByTestId('space-E041', hidden)).getByTestId('access-mark', hidden)).toBeTruthy();
  expect(within(screen.getByTestId('space-E002', hidden)).queryByTestId('access-mark', hidden)).toBeNull();
  expect(screen.getAllByTestId('access-mark', hidden)).toHaveLength(2);
  for (const label of ['Disponible', 'Ocupado', 'Fuera de servicio', 'Accesible']) expect(screen.getByText(label)).toBeOnTheScreen();
});

test('the summary gives the level and the whole lot in words', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Nivel 1: 4 libres de 70')).toBeOnTheScreen();
  expect(screen.getByText('En todo el parqueo: 211 libres de 280.')).toBeOnTheScreen();
  expect(screen.getByText('Sensores — libres: 4, ocupados: 66, fuera de servicio: 0.')).toBeOnTheScreen();
});

test('List free spaces expands a text list by block and names accessible spaces in words', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await fireEvent.press(await screen.findByRole('tab', { name: 'Nivel 2 · E071–E140' }));
  const toggle = screen.getByRole('button', { name: 'Ver espacios libres' });
  expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
  expect(screen.queryByText(/E081 \(accesible\)/)).toBeNull();

  await fireEvent.press(toggle);

  expect(screen.getByText(/E081 \(accesible\)/)).toBeOnTheScreen();
  expect(screen.getByText(/E071, E072/)).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Ver espacios libres' }).props.accessibilityState).toMatchObject({ expanded: true });
});

test('the English map uses the English copy', async () => {
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'en' });
  expect(await screen.findByRole('tab', { name: 'Nivel 1 · E001–E070' })).toBeOnTheScreen();
  expect(screen.getByText('Accessible')).toBeOnTheScreen();
  expect(screen.getByText('Whole lot: 211 free of 280.')).toBeOnTheScreen();
});

const withReserved = {
  ...spacesFixture,
  spaces: spacesFixture.spaces.map((s) => (s.code === 'E067' || s.code === 'E001' ? { ...s, reserved: true } : s)),
};

test('a reserved free cell draws the reserved bay; the legend lists Reservado; Tu espacio only when highlighted', async () => {
  stubLotApi(jest.mocked(http.request), undefined, undefined, withReserved);
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await screen.findByTestId('space-E067', hidden);
  expect(within(screen.getByTestId('space-E067', hidden)).getByTestId('shape-reserved', hidden)).toBeTruthy();
  // E001 is occupied and reserved: it stays a car.
  expect(within(screen.getByTestId('space-E001', hidden)).getByTestId('shape-car', hidden)).toBeTruthy();
  expect(screen.getByText('Reservado')).toBeOnTheScreen();
  expect(screen.queryByText('Tu espacio')).toBeNull();
  expect(screen.queryByTestId('yours-mark', hidden)).toBeNull();
});

test('the summary counts reserved apart, so the figures add up to the total, and the free list omits reserved', async () => {
  stubLotApi(jest.mocked(http.request), undefined, undefined, withReserved);
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Nivel 1: 3 libres · 1 reservados de 70')).toBeOnTheScreen();
  expect(screen.getByText('Sensores — libres: 3, reservados: 1, ocupados: 66, fuera de servicio: 0.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Ver espacios libres' }));
  expect(screen.getByText(/E068/)).toBeOnTheScreen();
  expect(screen.queryByText(/E067/)).toBeNull();
});

test('route params level=N2 and space=E087 open Nivel 2 and highlight E087', async () => {
  mockParams.level = 'N2';
  mockParams.space = 'E087';
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await screen.findByTestId('space-E087', hidden);
  expect(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }).props.accessibilityState).toMatchObject({ selected: true });
  expect(within(screen.getByTestId('space-E087', hidden)).getByTestId('yours-mark', hidden)).toBeTruthy();
  // A signed-out visitor gets a plain ring: neither the legend entry nor the text line says "your space".
  expect(screen.queryByText('Tu espacio')).toBeNull();
  expect(screen.queryByText('Tu espacio: E087')).toBeNull();
});

test.each([
  [{ level: 'N9', space: 'E087' }, 'Nivel 2 · E071–E140', true],
  [{ level: ['N2', 'N3'], space: 'E087' }, 'Nivel 2 · E071–E140', true],
  [{ level: 'n 2!', space: 'bad space!' }, 'Nivel 1 · E001–E070', false],
  [{ level: 'N2', space: 'ZZZ' }, 'Nivel 2 · E071–E140', false],
])('bad route params %j are ignored safely', async (params, selectedTab, highlighted) => {
  Object.assign(mockParams, params);
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect((await screen.findByRole('tab', { name: selectedTab })).props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.queryByTestId('yours-mark', hidden) !== null).toBe(highlighted);
  // The legend entry belongs to an assigned space only, so a param-only highlight never shows it.
  expect(screen.queryByText('Tu espacio')).toBeNull();
});

test('the Tu espacio legend and line show only while the space is on the selected level', async () => {
  signedInDriver([reservationConfirmedFixture]);
  mockParams.level = 'N2';
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Tu espacio: E087')).toBeOnTheScreen();
  expect(screen.getByText('Tu espacio')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('tab', { name: 'Nivel 1 · E001–E070' }));
  expect(screen.queryByText('Tu espacio')).toBeNull();
  expect(screen.queryByText('Tu espacio: E087')).toBeNull();
});

test('the assigned space wins over a stale space param (the link said E088, the driver now holds E087)', async () => {
  signedInDriver([reservationConfirmedFixture]);
  mockParams.level = 'N2';
  mockParams.space = 'E088';
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Tu espacio: E087')).toBeOnTheScreen();
  expect(within(screen.getByTestId('space-E087', hidden)).getByTestId('yours-mark', hidden)).toBeTruthy();
  expect(within(screen.getByTestId('space-E088', hidden)).queryByTestId('yours-mark', hidden)).toBeNull();
  expect(screen.queryByText('Tu espacio: E088')).toBeNull();
});

function signedInDriver(items: unknown[]) {
  useAuthStore.setState({ status: 'signedIn', user: { ...userFixture, role: 'driver' } } as never);
  const lots = jest.mocked(http.request).getMockImplementation()!;
  jest.mocked(http.request).mockImplementation(async (req) => {
    if (req.path === '/v1/reservations') return reply(200, listBody(items as never[], 5));
    return lots(req);
  });
}

test('a signed-in driver with an assigned space sees it highlighted without params', async () => {
  signedInDriver([reservationConfirmedFixture]);
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  expect(await screen.findByText('Tu espacio: E087')).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Nivel 2 · E071–E140' }).props.accessibilityState).toMatchObject({ selected: true });
  expect(within(screen.getByTestId('space-E087', hidden)).getByTestId('yours-mark', hidden)).toBeTruthy();
});

test('a driver still assigning highlights nothing', async () => {
  signedInDriver([reservationAssigningFixture]);
  await renderScreen(<LotMapScreen edge="tabBar" />, { language: 'es-DO' });
  await screen.findByTestId('space-E001', hidden);
  await waitFor(() => expect(jest.mocked(http.request).mock.calls.some(([r]) => r.path === '/v1/reservations')).toBe(true));
  await act(async () => {});
  expect(screen.queryByTestId('yours-mark', hidden)).toBeNull();
});

test('a signed-out visitor makes no reservations request', async () => {
  await renderScreen(<LotMapScreen edge="screen" />, { language: 'es-DO' });
  await screen.findByTestId('space-E001', hidden);
  expect(jest.mocked(http.request).mock.calls.filter(([r]) => r.path === '/v1/reservations')).toHaveLength(0);
});

test('new route params reset an earlier tab choice, and a later tab choice still wins', async () => {
  function Host() {
    const [, force] = useState(0);
    return (
      <>
        <LotMapScreen edge="tabBar" />
        <Pressable testID="reparam" onPress={() => force((n) => n + 1)} />
      </>
    );
  }
  mockParams.level = 'N2';
  mockParams.space = 'E087';
  await renderScreen(<Host />, { language: 'es-DO' });
  await screen.findByTestId('space-E087', hidden);
  await fireEvent.press(screen.getByRole('tab', { name: 'Nivel 1 · E001–E070' }));
  expect(screen.queryByTestId('space-E087', hidden)).toBeNull();

  // "Ver en el mapa" pushes other params onto the same screen.
  mockParams.level = 'N3';
  mockParams.space = 'E150';
  await fireEvent.press(screen.getByTestId('reparam'));
  expect(screen.getByRole('tab', { name: 'Nivel 3 · E141–E210' }).props.accessibilityState).toMatchObject({ selected: true });
  expect(within(screen.getByTestId('space-E150', hidden)).getByTestId('yours-mark', hidden)).toBeTruthy();

  await fireEvent.press(screen.getByRole('tab', { name: 'Nivel 1 · E001–E070' }));
  expect(screen.getByRole('tab', { name: 'Nivel 1 · E001–E070' }).props.accessibilityState).toMatchObject({ selected: true });
});
