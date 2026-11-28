import { fireEvent, screen, within } from '@testing-library/react-native';

import { http } from '@/services/runtime';
import { renderScreen } from '@/testing/render';
import { stubLotApi } from '@/testing/lot-api';

import { LotMapScreen } from './LotMapScreen';

jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('@/features/lot/live/useLiveLot', () => ({
  useLiveLot: () => ({ status: 'live', lastFrameAt: 0, spacesReady: true }),
}));

const hidden = { includeHiddenElements: true } as const;

beforeEach(() => {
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
