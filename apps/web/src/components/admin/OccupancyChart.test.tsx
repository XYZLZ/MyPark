import { screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { formatClock } from '@/lib/format/time';
import { renderWithProviders } from '@/testing/render';
import { OccupancyChart } from './OccupancyChart';

const POINTS = [
  { at: '2026-11-24T14:00:00Z', occupied: 10, available: 40, effective_capacity: 50 },
  { at: '2026-11-24T15:30:00Z', occupied: 25, available: 25, effective_capacity: 50 },
  { at: '2026-11-24T17:00:00Z', occupied: 48, available: 4, effective_capacity: 52 },
];

describe('OccupancyChart', () => {
  test('renders the chart and a toggle-able table with the same rows', () => {
    const { container, rerender } = renderWithProviders(
      <OccupancyChart points={POINTS} capacityLabel="Capacidad efectiva" view="chart" />,
    );
    const chart = screen.getByTestId('occupancy-chart');
    expect(chart).toHaveAttribute('aria-hidden', 'true');
    expect(chart.querySelector('svg')).not.toBeNull();
    expect(chart.querySelector('path.recharts-area-area')).not.toBeNull();
    expect(container.querySelector('table')).toBeNull();
    // Both series have a visible key, the dashed capacity line included; the text stays in ink.
    const keys = screen.getAllByRole('listitem');
    expect(keys.map((key) => key.textContent)).toEqual(['Ocupados', 'Capacidad efectiva']);
    expect(keys[1]!.querySelector('line')).toHaveAttribute('stroke-dasharray', '6 4');

    rerender(<OccupancyChart points={POINTS} capacityLabel="Capacidad efectiva" view="table" />);
    const table = screen.getByRole('table');
    const body = table.querySelectorAll('tbody tr');
    expect(body).toHaveLength(3);
    expect(within(body[0] as HTMLElement).getByText(formatClock(POINTS[0]!.at, 'es-DO'))).toBeInTheDocument();
    expect(within(body[2] as HTMLElement).getByText('52')).toBeInTheDocument();
    expect(table.querySelector('caption')).toHaveTextContent('Ocupación de hoy');
    expect(screen.getByRole('columnheader', { name: 'Capacidad efectiva' })).toBeInTheDocument();
    expect(screen.queryByTestId('occupancy-chart')).not.toBeInTheDocument();
  });

  test('empty points → empty state text, no chart', () => {
    renderWithProviders(<OccupancyChart points={[]} capacityLabel="Capacidad" view="chart" />);
    expect(screen.getByText('Aún no hay datos de ocupación para hoy.')).toBeInTheDocument();
    expect(screen.queryByTestId('occupancy-chart')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  test('uses no hex colors', () => {
    const { container } = renderWithProviders(
      <OccupancyChart points={POINTS} capacityLabel="Capacidad" view="chart" />,
    );
    expect(container.innerHTML).toContain('var(--color-brand-navy)');
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});
