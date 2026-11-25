import { lotFixture } from '@mypark/contracts/fixtures';
import { screen } from '@testing-library/react-native';

import { renderScreen } from '@/testing/render';

import { LotInfo } from './LotInfo';

const WEEK = {
  mon: { open: '06:00', close: '22:00' },
  tue: { open: '06:00', close: '22:00' },
  wed: { open: '06:00', close: '22:00' },
  thu: { open: '06:00', close: '22:00' },
  fri: { open: '06:00', close: '22:00' },
  sat: { open: '08:00', close: '20:00' },
  sun: { closed: true as const },
};

afterEach(() => jest.restoreAllMocks());

test('LotInfo shows the weekly schedule with a closed Sunday', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T16:00:00Z')); // a Wednesday in Santo Domingo
  await renderScreen(<LotInfo lot={{ ...lotFixture, opening_hours: { always_open: false, weekly: WEEK } }} />, { language: 'es-DO' });

  expect(screen.getByText('Lunes')).toBeTruthy();
  expect(screen.getAllByText('06:00 – 22:00')).toHaveLength(5);
  expect(screen.getByText('08:00 – 20:00')).toBeTruthy();
  expect(screen.getByText('Domingo')).toBeTruthy();
  expect(screen.getByText('Cerrado')).toBeTruthy();
  expect(screen.queryByText('El horario varía')).toBeNull();
  expect(screen.getAllByTestId(/^hours-/)).toHaveLength(7);
  expect(screen.getByTestId('hours-wed').props.accessibilityState).toEqual({ selected: true });
  expect(screen.getByTestId('hours-mon').props.accessibilityState).toEqual({ selected: false });
});

test('LotInfo keeps "Abierto 24 horas" for always_open', async () => {
  await renderScreen(<LotInfo lot={lotFixture} />, { language: 'es-DO' });

  expect(screen.getByText('Abierto 24 horas')).toBeTruthy();
  expect(screen.queryByText('Domingo')).toBeNull();
});
