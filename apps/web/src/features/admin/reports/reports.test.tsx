import { errorBody, heatmapFixture, occupancyHistoryFixture, peaksFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { router } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { ReportsPage } from './ReportsPage';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

beforeEach(() => {
  search = '';
  router.replace.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-26T15:00:00Z') });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BODIES: Record<string, unknown> = {
  occupancy: occupancyHistoryFixture,
  heatmap: heatmapFixture,
  peaks: peaksFixture,
};
const pathOf = (url: string) => new URL(url, 'http://x').pathname.split('/').pop()!;
/** Answers every analytics path with its own fixture; `first` replaces the first occupancy answer. */
const ok = (first?: () => Response) => {
  let occupancyCalls = 0;
  return (url: string) => {
    const name = pathOf(url);
    if (name === 'occupancy' && occupancyCalls++ === 0 && first) return first();
    return jsonResponse(200, successBody(BODIES[name]));
  };
};
/** The URLs requested for one analytics path, in order. */
const callsTo = (mock: ReturnType<typeof stubFetch>, name: string) =>
  mock.mock.calls.map((c) => new URL(String(c[0]), 'http://x')).filter((u) => pathOf(u.pathname) === name);
const urlOf = (mock: ReturnType<typeof stubFetch>, call = 0) => callsTo(mock, 'occupancy')[call]!;

describe('ReportsPage', () => {
  test('the page defaults to 8 semanas and requests from=2026-10-02&to=2026-11-26', async () => {
    const fetchMock = stubFetch(ok());
    renderWithProviders(<ReportsPage />);

    expect(screen.getByRole('heading', { level: 1, name: 'Reportes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '8 semanas' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByTestId('history-chart')).toBeInTheDocument();
    const url = urlOf(fetchMock);
    expect(url.pathname).toBe('/api/admin/v1/analytics/occupancy');
    expect(url.searchParams.get('from')).toBe('2026-10-02');
    expect(url.searchParams.get('to')).toBe('2026-11-26');
  });

  test('choosing 7 días updates the URL and refetches; custom applies only on Aplicar', async () => {
    const fetchMock = stubFetch(ok());
    const view = renderWithProviders(<ReportsPage />);
    await screen.findByTestId('history-chart');

    fireEvent.click(screen.getByRole('button', { name: '7 días' }));
    expect(router.replace).toHaveBeenCalledWith('/?range=7d');
    search = 'range=7d';
    view.rerender(<ReportsPage />);
    await waitFor(() => expect(callsTo(fetchMock, 'occupancy')).toHaveLength(2));
    expect(urlOf(fetchMock, 1).searchParams.get('from')).toBe('2026-11-20');

    router.replace.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Personalizado' }));
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-10' } });
    expect(router.replace).not.toHaveBeenCalled();
    expect(callsTo(fetchMock, 'occupancy')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(router.replace).toHaveBeenCalledWith('/?from=2026-11-01&to=2026-11-10');
  });

  test('custom range errors show inline without a request', async () => {
    const fetchMock = stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await screen.findByTestId('history-chart');
    fireEvent.click(screen.getByRole('button', { name: 'Personalizado' }));

    const apply = async (from: string, to: string, message: string) => {
      fireEvent.change(screen.getByLabelText('Desde'), { target: { value: from } });
      fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: to } });
      fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
    };
    await apply('2026-11-24', '2026-11-23', 'La fecha inicial debe ser anterior a la final.');
    await apply('2025-11-25', '2026-11-26', 'El rango no puede pasar de 366 días.');
    await apply('2026-11-20', '2026-11-27', 'El rango no puede terminar después de hoy.');
    expect(router.replace).not.toHaveBeenCalled();
    expect(callsTo(fetchMock, 'occupancy')).toHaveLength(1);
  });

  test('a 429 shows the wait from Retry-After inline, with a retry button', async () => {
    const fetchMock = stubFetch(ok(() => jsonResponse(429, errorBody('rate_limit.exceeded'), { 'Retry-After': '30' })));
    renderWithProviders(<ReportsPage />);

    expect(await screen.findByText('Demasiados intentos. Inténtalo de nuevo en 30 s.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('history-chart')).toBeInTheDocument();
    expect(callsTo(fetchMock, 'occupancy')).toHaveLength(2);
    // The failure stayed in its own section: the heatmap loaded once.
    expect(callsTo(fetchMock, 'heatmap')).toHaveLength(1);
  });

  test('the chart and table toggle shows the same buckets as a table', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await screen.findByTestId('history-chart');
    fireEvent.click(screen.getAllByRole('button', { name: 'Tabla' })[0]!);
    expect(await screen.findByRole('table', { name: 'Ocupación en el período' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Ocupación en el período' }).querySelectorAll('tbody tr')).toHaveLength(4);
  });

  test('renders the heatmap and peaks from the seeded fixture', async () => {
    const fetchMock = stubFetch(ok());
    renderWithProviders(<ReportsPage />);

    const chart = await screen.findByTestId('heatmap-chart');
    expect(chart.querySelectorAll('title')).toHaveLength(168);
    const url = callsTo(fetchMock, 'heatmap')[0]!;
    expect(url.searchParams.get('from')).toBe('2026-10-02');
    expect(url.searchParams.get('to')).toBe('2026-11-26');

    const peaks = await screen.findByRole('table', { name: 'Períodos pico' });
    const rows = within(peaks).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '1Mié 11:00–12:0092 %',
      '2Mar 12:00–13:0091 %',
      '3Jue 10:00–11:0090 %',
      '4Lun 13:00–14:0089 %',
      '5Vie 11:00–12:0088 %',
    ]);
    const help = screen.getByText('Cada vez que el parqueo llegó a 0 espacios libres.');
    const card = screen.getByText('Veces lleno').closest('[aria-describedby]')!;
    expect(card).toHaveAttribute('aria-describedby', help.id);
    expect(card).toHaveTextContent('9');
  });

  test('the heatmap has its own chart and table toggle', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await screen.findByTestId('heatmap-chart');
    fireEvent.click(screen.getAllByRole('button', { name: 'Tabla' })[1]!);
    expect(screen.getByRole('table', { name: 'Ocupación por día y hora' })).toBeInTheDocument();
    expect(screen.queryByTestId('heatmap-chart')).not.toBeInTheDocument();
  });

  test('peaks empty state when cells is empty and times_full 0', async () => {
    stubFetch((url: string) =>
      pathOf(url) === 'peaks' ? jsonResponse(200, successBody({ ...peaksFixture, cells: [], times_full: 0 })) : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    expect(await screen.findByText('No hay períodos pico en este rango.')).toBeInTheDocument();
    expect(screen.queryByText('Veces lleno')).not.toBeInTheDocument();
  });

  test('report sections stack below 1024 px and use two columns at 1280 px', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    const grid = screen.getByTestId('reports-grid');
    expect(grid).toHaveClass('grid-cols-1', 'xl:grid-cols-2');
    expect(grid.className).not.toMatch(/(^|\s)(sm|md|lg):grid-cols/);
    await screen.findByTestId('history-chart');
  });
});
