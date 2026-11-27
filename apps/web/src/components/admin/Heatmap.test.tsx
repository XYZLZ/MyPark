import { heatmapFixture } from '@mypark/contracts/fixtures';
import { screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { Heatmap, heatmapBin } from './Heatmap';

const cells = heatmapFixture.cells.map((c) => ({ ...c }));

describe('heatmapBin', () => {
  test('0 → 0; 19.9 → 0; 20 → 1; 59.9 → 2; 80 → 4; 100 → 4; null → null', () => {
    expect(heatmapBin(0)).toBe(0);
    expect(heatmapBin(19.9)).toBe(0);
    expect(heatmapBin(20)).toBe(1);
    expect(heatmapBin(39.9)).toBe(1);
    expect(heatmapBin(40)).toBe(2);
    expect(heatmapBin(59.9)).toBe(2);
    expect(heatmapBin(60)).toBe(3);
    expect(heatmapBin(79.9)).toBe(3);
    expect(heatmapBin(80)).toBe(4);
    expect(heatmapBin(100)).toBe(4);
    expect(heatmapBin(null)).toBeNull();
  });
});

describe('Heatmap', () => {
  test('renders 168 cells with a title each, from heatmapFixture', () => {
    const { container } = renderWithProviders(<Heatmap cells={cells} view="chart" />);
    const chart = screen.getByTestId('heatmap-chart');
    expect(chart).toHaveAttribute('viewBox');
    expect(chart).toHaveAttribute('width', '100%');
    const titles = [...chart.querySelectorAll('title')].map((t) => t.textContent);
    expect(titles).toHaveLength(168);
    expect(titles).toContain('Lun 00:00 · 15 % · 96 muestras');
    expect(titles).toContain('Lun 10:00 · 88 % · 96 muestras');
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  test('below sm the chart scrolls inside a labelled focusable region at a readable width', () => {
    renderWithProviders(<Heatmap cells={cells} view="chart" />);
    const region = screen.getByRole('region', { name: 'Mapa de calor, desplazable en horizontal' });
    expect(region).toBe(screen.getByTestId('heatmap-scroll'));
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveClass('overflow-x-auto');
    const chart = screen.getByTestId('heatmap-chart');
    expect(region).toContainElement(chart);
    expect(chart).toHaveClass('min-w-[560px]', 'sm:min-w-0');
    // The legend stays outside the scroll region, so it wraps instead of scrolling.
    expect(region).not.toContainElement(screen.getByRole('list', { name: 'Leyenda' }));
  });

  test('null cells render as no data', () => {
    renderWithProviders(<Heatmap cells={cells} view="chart" />);
    const chart = screen.getByTestId('heatmap-chart');
    const cell = chart.querySelector('[data-weekday="7"][data-hour="3"]')!;
    expect(cell).toHaveAttribute('data-bin', 'none');
    expect(cell.querySelector('title')).toHaveTextContent('Dom 03:00 · Sin datos');
    expect(cell.querySelector('rect')).toHaveClass('fill-surface-sunken');
    expect(cell.querySelector('text')).toHaveTextContent('—');
  });

  test('the legend lists the five bins and Sin datos', () => {
    renderWithProviders(<Heatmap cells={cells} view="chart" />);
    const legend = screen.getByRole('list', { name: 'Leyenda' });
    expect(within(legend).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      '0–20 %',
      '20–40 %',
      '40–60 %',
      '60–80 %',
      '80–100 %',
      'Sin datos',
    ]);
  });

  test('the cell text color switches to the contrast color on bins 3 and 4', () => {
    // The fixture has no value in [60,80), so one cell is set there.
    const withBin3 = cells.map((c) => (c.weekday === 1 && c.hour === 0 ? { ...c, occupancy_pct: 70 } : c));
    renderWithProviders(<Heatmap cells={withBin3} view="chart" />);
    const chart = screen.getByTestId('heatmap-chart');
    const text = (bin: number) => chart.querySelector(`[data-bin="${bin}"] text`)!;
    for (const bin of [0, 1, 2]) expect(text(bin)).toHaveClass('fill-ink');
    for (const bin of [3, 4]) expect(text(bin)).toHaveClass('fill-brand-primary-contrast');
    const fill = (bin: number) => (chart.querySelector(`[data-bin="${bin}"] rect`) as SVGElement).style.fill;
    expect([0, 1, 2, 3, 4].map(fill)).toEqual(
      [12, 30, 48, 70, 84].map((x) => `color-mix(in oklab, var(--color-brand-navy) ${x}%, var(--color-surface))`),
    );
  });

  test('hour labels show every hour at 1280 px and every third hour below', () => {
    renderWithProviders(<Heatmap cells={cells} view="chart" />);
    const labels = [...screen.getByTestId('heatmap-chart').querySelectorAll('[data-hour-label]')];
    expect(labels).toHaveLength(24);
    for (const label of labels) {
      const hour = Number(label.getAttribute('data-hour-label'));
      if (hour % 3 === 0) expect(label).not.toHaveClass('hidden');
      else expect(label).toHaveClass('hidden', 'xl:block');
    }
  });

  test('heatmap table fallback has 7 rows and 24 columns with row and column headers', () => {
    renderWithProviders(<Heatmap cells={cells} view="table" />);
    expect(screen.queryByTestId('heatmap-chart')).not.toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Ocupación por día y hora' });
    expect(table.closest('.overflow-x-auto')).not.toBeNull();
    expect(table.querySelectorAll('tbody tr')).toHaveLength(7);
    expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(1 + 24);
    const rows = [...table.querySelectorAll('tbody tr')];
    for (const row of rows) {
      expect(row.querySelector('th[scope="row"]')).not.toBeNull();
      expect(row.querySelectorAll('td')).toHaveLength(24);
    }
    const empty = rows[6]!.querySelectorAll('td')[3]!;
    expect(empty).toHaveTextContent('—');
    expect(within(empty).getByText('Sin datos')).toBeInTheDocument();
  });
});
