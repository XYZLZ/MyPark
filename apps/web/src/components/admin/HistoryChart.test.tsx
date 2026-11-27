import { occupancyHistoryFixture } from '@mypark/contracts/fixtures';
import { screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { HistoryChart, historyRows } from './HistoryChart';

const history = { ...occupancyHistoryFixture, points: occupancyHistoryFixture.points.map((p) => ({ ...p })) };

describe('HistoryChart', () => {
  test('history chart breaks the line at a missing bucket', () => {
    const rows = historyRows(history, 'es-DO');
    expect(rows).toHaveLength(5);
    expect(rows[2]).toMatchObject({ occupied: null, capacity: null });
    expect(rows.filter((row) => row.occupied === null)).toHaveLength(1);
    expect(rows[1]!.occupied).toBe(62);
    expect(rows[3]!.occupied).toBe(91.3);

    const { container } = renderWithProviders(<HistoryChart history={history} view="chart" />);
    const chart = screen.getByTestId('history-chart');
    expect(chart).toHaveAttribute('aria-hidden', 'true');
    expect(chart.querySelector('path.recharts-area-area')).not.toBeNull();
    expect(screen.getAllByRole('listitem').map((k) => k.textContent)).toEqual(['Ocupados (promedio)', 'Capacidad efectiva (promedio)']);
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  test('consecutive buckets add no break row, and 1d steps are a day', () => {
    const daily = {
      ...history,
      granularity: '1d' as const,
      points: [
        { ...history.points[0]!, bucket_start: '2026-11-21T00:00:00-04:00' },
        { ...history.points[1]!, bucket_start: '2026-11-22T00:00:00-04:00' },
        { ...history.points[2]!, bucket_start: '2026-11-24T00:00:00-04:00' },
      ],
    };
    expect(historyRows(daily, 'es-DO').map((r) => r.occupied)).toEqual([38.5, 62, null, 91.3]);
    expect(historyRows({ ...history, points: history.points.slice(0, 2) }, 'es-DO')).toHaveLength(2);
  });

  test('history table fallback lists every bucket with — for a null percentage', () => {
    const points = history.points.map((p, i) => (i === 1 ? { ...p, occupancy_pct: null } : p));
    renderWithProviders(<HistoryChart history={{ ...history, points }} view="table" />);
    const table = screen.getByRole('table');
    const body = table.querySelectorAll('tbody tr');
    expect(body).toHaveLength(4);
    expect(within(body[1] as HTMLElement).getByText('—')).toBeInTheDocument();
    expect(within(body[0] as HTMLElement).getByText('38.5')).toBeInTheDocument();
    expect(table.querySelector('caption')).toHaveTextContent('Ocupación en el período');
    expect(screen.queryByTestId('history-chart')).not.toBeInTheDocument();
  });

  test('no points shows the empty text', () => {
    renderWithProviders(<HistoryChart history={{ ...history, points: [] }} view="chart" />);
    expect(screen.getByText('No hay datos de ocupación en este período.')).toBeInTheDocument();
  });
});
