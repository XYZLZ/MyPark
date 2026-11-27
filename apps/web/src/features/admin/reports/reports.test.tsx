import {
  errorBody,
  heatmapFixture,
  occupancyHistoryFixture,
  peaksFixture,
  reservationMetricsFixture,
  revenueSummaryFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { router } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { saveBlob } from './download';
import { ReportsPage } from './ReportsPage';

let search = '';
vi.mock('./download', () => ({ saveBlob: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

beforeEach(() => {
  search = '';
  router.replace.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-26T15:00:00Z') });
});

afterEach(() => {
  cleanup();
  vi.mocked(saveBlob).mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BODIES: Record<string, unknown> = {
  occupancy: occupancyHistoryFixture,
  heatmap: heatmapFixture,
  peaks: peaksFixture,
  reservations: reservationMetricsFixture,
  revenue: revenueSummaryFixture,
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

  test('reservation cards show the fixture totals and — for a null no-show rate', async () => {
    stubFetch(ok());
    const view = renderWithProviders(<ReportsPage />);
    const panel = (await screen.findByText('Creadas')).closest('section')!;
    const card = (label: string) => within(panel).getByText(label).closest('div')!;
    expect(card('Creadas')).toHaveTextContent('30');
    expect(card('Confirmadas')).toHaveTextContent('24');
    expect(card('Canceladas con reembolso')).toHaveTextContent('3');
    expect(card('Canceladas sin reembolso')).toHaveTextContent('1');
    expect(card('Tasa de no-show')).toHaveTextContent(/^Tasa de no-show10[.,]0 %$/);
    expect(card('Ingresos por tarifas')).toHaveTextContent('RD$2,700.00');
    expect(card('Ingresos por tarifas')).toHaveTextContent('De las reservas creadas en el período');
    view.unmount();

    stubFetch((url: string) =>
      pathOf(url) === 'reservations'
        ? jsonResponse(200, successBody({ ...reservationMetricsFixture, totals: { ...reservationMetricsFixture.totals, no_show_rate: null } }))
        : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    const again = (await screen.findByText('Creadas')).closest('section')!;
    expect(within(again).getByText('Tasa de no-show').closest('div')).toHaveTextContent(/^Tasa de no-show—$/);
  });

  test('the per-day reservation table is collapsed until asked for', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await screen.findByText('Creadas');
    expect(screen.queryByRole('table', { name: 'Reservas por día' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver por día' }));
    const table = screen.getByRole('table', { name: 'Reservas por día' });
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  test('revenue cards show three lines and a negative net in the danger color', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    const panel = (await screen.findByText('Tarifas de reserva')).closest('section')!;
    expect(within(panel).getByText('Cobrado en el período')).toBeInTheDocument();
    for (const name of ['Tarifas de reserva', 'Estadías con ticket', 'Estadías con reserva']) {
      expect(within(panel).getByText(name)).toBeInTheDocument();
    }
    const fee = within(panel).getByText('Tarifas de reserva').closest('div')!;
    expect(fee).toHaveTextContent('Reembolsos');
    const negative = within(fee).getByText('-RD$150.00');
    expect(negative).toHaveClass('text-danger');
    const ticket = within(panel).getByText('Estadías con ticket').closest('div')!;
    expect(ticket).toHaveTextContent('RD$2,000.00');
    expect(within(panel).getByText('RD$2,450.00')).toBeInTheDocument();
  });

  const csvAnswer = (name: string) =>
    new Response('a,b\r\n', {
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` },
    });
  const revenuePanel = async () => (await screen.findByText('Tarifas de reserva')).closest('section')!;
  const isRevenueCsv = (url: string) => new URL(url, 'http://x').pathname.endsWith('revenue.csv');

  test('CSV button downloads with the server filename', async () => {
    const fetchMock = stubFetch((url: string) =>
      isRevenueCsv(url) ? csvAnswer('mypark-revenue-2026-10-02-2026-11-26.csv') : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    const button = within(await revenuePanel()).getByRole('button', { name: 'Descargar CSV' });
    expect(button).toHaveAccessibleDescription('Ingresos');
    fireEvent.click(button);
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveBlob).mock.calls[0]![1]).toBe('mypark-revenue-2026-10-02-2026-11-26.csv');
    expect(vi.mocked(saveBlob).mock.calls[0]![0]).toBeInstanceOf(Blob);
    const csv = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://x')).find((u) => u.pathname.endsWith('revenue.csv'))!;
    expect(csv.searchParams.get('from')).toBe('2026-10-02');
    expect(csv.searchParams.get('to')).toBe('2026-11-26');
  });

  test('there is one CSV button per table', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await revenuePanel();
    await screen.findByTestId('heatmap-chart');
    expect(screen.getAllByRole('button', { name: 'Descargar CSV' })).toHaveLength(5);
  });

  test('CSV button shows a 429 with the retry seconds and stays usable', async () => {
    stubFetch((url: string) =>
      isRevenueCsv(url) ? jsonResponse(429, errorBody('rate_limit.exceeded'), { 'Retry-After': '42' }) : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    const panel = await revenuePanel();
    const button = within(panel).getByRole('button', { name: 'Descargar CSV' });
    fireEvent.click(button);
    expect(await within(panel).findByText('Demasiados intentos. Inténtalo de nuevo en 42 s.')).toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(saveBlob).not.toHaveBeenCalled();
  });

  test('CSV button is disabled while a download is in flight', async () => {
    let release!: (r: Response) => void;
    stubFetch((url: string) =>
      isRevenueCsv(url)
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    const button = within(await revenuePanel()).getByRole('button', { name: 'Descargar CSV' });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    const live = within(await revenuePanel()).getByRole('status');
    expect(live).toHaveTextContent('Descargando…');
    expect(live).toHaveAttribute('aria-live', 'polite');
    release(csvAnswer('mypark-revenue-2026-10-02-2026-11-26.csv'));
    await waitFor(() => expect(button).toBeEnabled());
    expect(saveBlob).toHaveBeenCalledTimes(1);
  });

  test('each section shows its own error without hiding the others', async () => {
    stubFetch((url: string) => (pathOf(url) === 'revenue' ? jsonResponse(500, errorBody('internal.unexpected')) : ok()(url)));
    renderWithProviders(<ReportsPage />);
    expect(await screen.findByText('Creadas')).toBeInTheDocument();
    expect(await screen.findByTestId('history-chart')).toBeInTheDocument();
    const revenue = (await screen.findByRole('heading', { name: 'Ingresos' })).closest('section')!;
    expect(within(revenue).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    expect(screen.queryByText('Estadías con ticket')).not.toBeInTheDocument();
  });
});
