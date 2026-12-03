import {
  errorBody,
  heatmapFixture,
  occupancyHistoryFixture,
  occupancyWeeklyFixture,
  peaksFixture,
  reservationPeriodsFixture,
  revenueReportFixture,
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
/** Mirrors the browser URL in both places the code reads it: `useSearchParams` and `window.location`. */
function setUrl(query: string) {
  search = query;
  window.history.replaceState(null, '', query ? `/?${query}` : '/');
}
vi.mock('./download', () => ({ saveBlob: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

beforeEach(() => {
  setUrl('');
  router.replace.mockReset();
  // Like the real router: the URL changes, but a test decides when the page re-renders.
  router.replace.mockImplementation((href: string) => setUrl(href.split('?')[1] ?? ''));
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
  reservations: reservationPeriodsFixture,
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
    setUrl('range=7d');
    view.rerender(<ReportsPage />);
    await waitFor(() => expect(callsTo(fetchMock, 'occupancy')).toHaveLength(2));
    expect(urlOf(fetchMock, 1).searchParams.get('from')).toBe('2026-11-20');

    router.replace.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Personalizado' }));
    const custom = within(screen.getByRole('form', { name: 'Personalizado' }));
    fireEvent.change(custom.getByLabelText('Desde'), { target: { value: '2026-11-01' } });
    fireEvent.change(custom.getByLabelText('Hasta'), { target: { value: '2026-11-10' } });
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
      const custom = within(screen.getByRole('form', { name: 'Personalizado' }));
      fireEvent.change(custom.getByLabelText('Desde'), { target: { value: from } });
      fireEvent.change(custom.getByLabelText('Hasta'), { target: { value: to } });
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
      '1Mié 11:00–12:0092 %96',
      '2Mar 12:00–13:0091 %96',
      '3Jue 10:00–11:0090 %96',
      '4Lun 13:00–14:0089 %96',
      '5Vie 11:00–12:0088 %96',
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
    const panel = (await screen.findByRole('table', { name: 'Reservas' })).closest('section')!;
    const card = (label: string) => within(panel).getAllByText(label).find((el) => el.tagName === 'P')!.closest('div')!;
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
        ? jsonResponse(200, successBody({ ...reservationPeriodsFixture, totals: { ...reservationPeriodsFixture.totals, no_show_rate: null } }))
        : ok()(url),
    );
    renderWithProviders(<ReportsPage />);
    const again = (await screen.findByRole('table', { name: 'Reservas' })).closest('section')!;
    expect(within(again).getAllByText('Tasa de no-show').find((el) => el.tagName === 'P')!.closest('div')).toHaveTextContent(/^Tasa de no-show—$/);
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
    // Assert the content, not `instanceof Blob`: under jsdom on Node 22 `Response.blob()`
    // returns Node's Blob, a different class from jsdom's global Blob.
    const blob = vi.mocked(saveBlob).mock.calls[0]![0];
    expect(blob.type).toMatch(/^text\/csv/);
    expect(await blob.text()).toBe('a,b\r\n');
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
    expect(await screen.findByRole('table', { name: 'Reservas' })).toBeInTheDocument();
    expect(await screen.findByTestId('history-chart')).toBeInTheDocument();
    const revenue = (await screen.findByRole('heading', { name: 'Ingresos' })).closest('section')!;
    expect(within(revenue).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    expect(screen.queryByText('Estadías con ticket')).not.toBeInTheDocument();
  });

  describe('item filters', () => {
    const startClock = () => {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-11-26T15:00:00Z') });
    };
    const loadAll = async () => {
      await screen.findByTestId('history-chart');
      await screen.findByTestId('heatmap-chart');
      await screen.findByText('Veces lleno');
      await screen.findByRole('table', { name: 'Reservas' });
      await screen.findByText('Tarifas de reserva');
    };
    const OCC = 0;
    const HM = 1;
    const PK = 2;
    const weekdayChips = (section: number) => within(screen.getAllByRole('group', { name: 'Días' })[section]!);
    /** Lets the URL write happen, then re-renders as Next would and returns to real timers. */
    const settle = (view: ReturnType<typeof renderWithProviders>, ms: number) => {
      vi.advanceTimersByTime(ms);
      vi.useRealTimers();
      view.rerender(<ReportsPage />);
    };
    const csvAnswerFor = (name: string) =>
      new Response('a,b\r\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` },
      });
    const withCsv = (url: string) => (url.includes('.csv') ? csvAnswerFor('x.csv') : ok()(url));
    const csvUrls = (mock: ReturnType<typeof stubFetch>) =>
      mock.mock.calls.map((c) => new URL(String(c[0]), 'http://x')).filter((u) => u.pathname.endsWith('.csv'));

    test('five quick weekday toggles make one heatmap request', async () => {
      const fetchMock = stubFetch(ok());
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      expect(callsTo(fetchMock, 'heatmap')).toHaveLength(1);

      startClock();
      for (const day of ['Lun', 'Mar', 'Mié', 'Jue', 'Vie']) fireEvent.click(weekdayChips(HM).getByRole('button', { name: day }));
      vi.advanceTimersByTime(399);
      expect(router.replace).not.toHaveBeenCalled();
      settle(view, 1);
      expect(router.replace).toHaveBeenCalledTimes(1);
      expect(router.replace.mock.calls[0]![1]).toEqual({ scroll: false });
      await waitFor(() => expect(callsTo(fetchMock, 'heatmap')).toHaveLength(2));
      expect(callsTo(fetchMock, 'heatmap')[1]!.searchParams.get('weekdays')).toBe('1,2,3,4,5');
    });

    test('changing the heatmap filters does not refetch occupancy, peaks, reservations or revenue', async () => {
      const fetchMock = stubFetch(ok());
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      startClock();
      fireEvent.click(weekdayChips(HM).getByRole('button', { name: 'Sáb' }));
      settle(view, 400);
      await waitFor(() => expect(callsTo(fetchMock, 'heatmap')).toHaveLength(2));
      for (const name of ['occupancy', 'peaks', 'reservations', 'revenue']) expect(callsTo(fetchMock, name)).toHaveLength(1);
    });

    test('the CSV request carries the same search as the view', async () => {
      setUrl('occ_weekdays=6,7&occ_hour_from=8&hm_weekdays=1&hm_hour_to=18&pk_n=10&pk_weekdays=5');
      const fetchMock = stubFetch(withCsv);
      renderWithProviders(<ReportsPage />);
      await loadAll();
      const buttons = screen.getAllByRole('button', { name: 'Descargar CSV' });
      expect(buttons).toHaveLength(5);
      for (const button of buttons) fireEvent.click(button);
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(5));
      for (const name of ['occupancy', 'heatmap', 'peaks', 'reservations', 'revenue']) {
        const view = callsTo(fetchMock, name).at(-1)!;
        const csv = csvUrls(fetchMock).find((u) => u.pathname.endsWith(`${name}.csv`))!;
        expect(csv.search).toBe(view.search);
      }
      expect(callsTo(fetchMock, 'heatmap')[0]!.searchParams.get('weekdays')).toBe('1');
      expect(callsTo(fetchMock, 'heatmap')[0]!.searchParams.get('hour_to')).toBe('18');
      expect(callsTo(fetchMock, 'occupancy')[0]!.searchParams.get('weekdays')).toBe('6,7');
      expect(callsTo(fetchMock, 'peaks')[0]!.searchParams.get('n')).toBe('10');
    });

    test('changing the range keeps the item filters', async () => {
      setUrl('hm_weekdays=1');
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await loadAll();
      fireEvent.click(screen.getByRole('button', { name: '7 días' }));
      expect(router.replace).toHaveBeenCalledWith('/?range=7d&hm_weekdays=1');
    });

    test('two items changed within 400 ms both stay in the URL', async () => {
      const fetchMock = stubFetch(ok());
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      startClock();
      fireEvent.click(weekdayChips(HM).getByRole('button', { name: 'Lun' }));
      vi.advanceTimersByTime(200);
      fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: '10' } });
      vi.advanceTimersByTime(200);
      expect(router.replace).toHaveBeenCalledTimes(1);
      settle(view, 200);
      expect(router.replace).toHaveBeenCalledTimes(2);
      expect(search).toContain('hm_weekdays=1');
      expect(search).toContain('pk_n=10');
      await waitFor(() => expect(callsTo(fetchMock, 'peaks')).toHaveLength(2));
      expect(callsTo(fetchMock, 'heatmap')).toHaveLength(2);
      expect(callsTo(fetchMock, 'occupancy')).toHaveLength(1);
    });

    const panelOf = async (name: string) => (await screen.findByRole('heading', { name })).closest('section')!;
    const reservationsUrls = (mock: ReturnType<typeof stubFetch>) => callsTo(mock, 'reservations');

    test('the reservations table is visible and has every CSV column', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      const table = await screen.findByRole('table', { name: 'Reservas' });
      const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
      expect(headers).toEqual([
        'Período',
        'Creadas',
        'Confirmadas',
        'Pendientes de pago',
        'Confirmadas, por llegar',
        'En el parqueo',
        'Completadas',
        'Canceladas con reembolso',
        'Canceladas sin reembolso',
        'Vencidas sin pagar',
        'No-show',
        'Ingresos por tarifas',
      ]);
      const rows = table.querySelectorAll('tbody tr');
      expect(rows).toHaveLength(reservationPeriodsFixture.periods.length);
      const first = reservationPeriodsFixture.periods[0]!;
      expect(rows[0]).toHaveTextContent(`${first.period_start} – ${first.period_end}`);
      expect(rows[0]).toHaveTextContent('RD$1,200.00');
    });

    test('a single-day period shows one date', async () => {
      stubFetch((url: string) =>
        pathOf(url) === 'reservations'
          ? jsonResponse(
              200,
              successBody({
                ...reservationPeriodsFixture,
                periods: [{ ...reservationPeriodsFixture.periods[0]!, period_start: '2026-11-18', period_end: '2026-11-18' }],
              }),
            )
          : ok()(url),
      );
      renderWithProviders(<ReportsPage />);
      const table = await screen.findByRole('table', { name: 'Reservas' });
      const label = table.querySelector('tbody th')!;
      expect(label.textContent).toBe('2026-11-18');
    });

    test('reservation status chips filter the request and the totals', async () => {
      const fetchMock = stubFetch((url: string) =>
        pathOf(url) === 'reservations' && url.includes('status=completed')
          ? jsonResponse(200, successBody({ ...reservationPeriodsFixture, totals: { ...reservationPeriodsFixture.totals, created: 18 } }))
          : ok()(url),
      );
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      const panel = await panelOf('Reservas');
      startClock();
      fireEvent.click(within(panel).getByRole('button', { name: 'Completada' }));
      settle(view, 400);
      await waitFor(() => expect(reservationsUrls(fetchMock)).toHaveLength(2));
      const url = reservationsUrls(fetchMock)[1]!;
      expect(url.searchParams.get('status')).toBe('completed');
      expect(url.searchParams.get('group')).toBe('day');
      await waitFor(() =>
        expect(within(panel).getAllByText('Creadas').find((el) => el.tagName === 'P')!.closest('div')).toHaveTextContent('18'),
      );
    });

    test('the reservation group select sends group and the CSV search equals it', async () => {
      const fetchMock = stubFetch(withCsv);
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      const panel = await panelOf('Reservas');
      startClock();
      fireEvent.change(within(panel).getByLabelText('Agrupar por'), { target: { value: 'week' } });
      settle(view, 400);
      await waitFor(() => expect(reservationsUrls(fetchMock)).toHaveLength(2));
      const url = reservationsUrls(fetchMock)[1]!;
      expect(url.searchParams.get('group')).toBe('week');
      fireEvent.click(within(panel).getByRole('button', { name: 'Descargar CSV' }));
      await waitFor(() => expect(saveBlob).toHaveBeenCalled());
      const csv = csvUrls(fetchMock).find((u) => u.pathname.endsWith('reservations.csv'))!;
      expect(csv.search).toBe(url.search);
    });

    test('the no-show rate card reads the filtered totals', async () => {
      stubFetch((url: string) =>
        pathOf(url) === 'reservations'
          ? jsonResponse(200, successBody({ ...reservationPeriodsFixture, totals: { ...reservationPeriodsFixture.totals, no_show_rate: null } }))
          : ok()(url),
      );
      renderWithProviders(<ReportsPage />);
      const table = await screen.findByRole('table', { name: 'Reservas' });
      const card = within(table.closest('section')!).getAllByText('Tasa de no-show').find((el) => el.tagName === 'P')!.closest('div')!;
      expect(card).toHaveTextContent(/^Tasa de no-show—$/);
    });

    test('revenue source and method chips filter the request', async () => {
      const fetchMock = stubFetch(ok());
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      const panel = await panelOf('Ingresos');
      startClock();
      fireEvent.click(within(panel).getByRole('button', { name: 'Tickets del mostrador' }));
      fireEvent.click(within(panel).getByRole('button', { name: 'Efectivo' }));
      settle(view, 400);
      await waitFor(() => expect(callsTo(fetchMock, 'revenue')).toHaveLength(2));
      const url = callsTo(fetchMock, 'revenue')[1]!;
      expect(url.searchParams.get('source')).toBe('desk_ticket');
      expect(url.searchParams.get('method')).toBe('cash');
    });

    test('revenue with a group shows the period table', async () => {
      setUrl('rev_group=day');
      stubFetch((url: string) => (pathOf(url) === 'revenue' ? jsonResponse(200, successBody(revenueReportFixture)) : ok()(url)));
      renderWithProviders(<ReportsPage />);
      const table = await screen.findByRole('table', { name: 'Ingresos por período' });
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
        'Período',
        'Concepto',
        'Pagos',
        'Bruto',
        'Reembolsos',
        'Neto',
      ]);
      expect(table.querySelectorAll('tbody tr')).toHaveLength(6);
      expect(within(table).getByText('-RD$150.00')).toHaveClass('text-danger');
    });

    test('revenue without a group keeps the three cards and no period table', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await screen.findByText('Tarifas de reserva');
      expect(screen.queryByRole('table', { name: 'Ingresos por período' })).not.toBeInTheDocument();
      expect(screen.getByText('Estadías con ticket')).toBeInTheDocument();
    });

    test('a bucket too fine for the new range falls back to automatic without a request', async () => {
      setUrl('range=7d&occ_bucket=5m');
      const fetchMock = stubFetch(ok());
      const view = renderWithProviders(<ReportsPage />);
      await screen.findByTestId('history-chart');
      expect(callsTo(fetchMock, 'occupancy')[0]!.searchParams.get('bucket')).toBe('5m');
      expect(screen.getAllByLabelText('Agrupar por')[0]!).toHaveValue('5m');

      setUrl('range=8w&occ_bucket=5m');
      view.rerender(<ReportsPage />);
      const select = screen.getAllByLabelText('Agrupar por')[0]!;
      await waitFor(() => expect(select).toHaveValue('auto'));
      const fine = within(select).getByRole('option', { name: /5 minutos/ });
      expect(fine).toBeDisabled();
      expect(fine).toHaveAttribute('title', 'No disponible para este rango');
      expect(fine).toHaveTextContent('No disponible para este rango');
      await waitFor(() => expect(callsTo(fetchMock, 'occupancy')).toHaveLength(2));
      expect(callsTo(fetchMock, 'occupancy')[1]!.searchParams.has('bucket')).toBe(false);
    });

    test('the hour selects cannot form an inverted range', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await loadAll();
      const hours = within(screen.getAllByRole('group', { name: 'Horario' })[0]!);
      fireEvent.change(hours.getByLabelText('Desde'), { target: { value: '10' } });
      const disabled = (select: HTMLElement) =>
        within(select)
          .getAllByRole('option')
          .filter((o) => (o as HTMLOptionElement).disabled)
          .map((o) => o.textContent);
      expect(disabled(hours.getByLabelText('Hasta'))).toEqual(['01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '10:00']);
      fireEvent.change(hours.getByLabelText('Hasta'), { target: { value: '12' } });
      expect(disabled(hours.getByLabelText('Desde'))).toEqual(['12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00']);
    });

    test('peaks offers 5, 10 and 20 and sends n', async () => {
      const fetchMock = stubFetch(withCsv);
      const view = renderWithProviders(<ReportsPage />);
      await loadAll();
      const select = screen.getByLabelText('Mostrar');
      expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Los 5 principales', 'Los 10 principales', 'Los 20 principales']);
      startClock();
      fireEvent.change(select, { target: { value: '10' } });
      settle(view, 400);
      await waitFor(() => expect(callsTo(fetchMock, 'peaks')).toHaveLength(2));
      expect(callsTo(fetchMock, 'peaks')[1]!.searchParams.get('n')).toBe('10');
      const peaksPanel = screen.getByRole('heading', { name: 'Períodos pico' }).closest('section')!;
      fireEvent.click(within(peaksPanel).getByRole('button', { name: 'Descargar CSV' }));
      await waitFor(() => expect(saveBlob).toHaveBeenCalled());
      expect(csvUrls(fetchMock).find((u) => u.pathname.endsWith('peaks.csv'))!.searchParams.get('n')).toBe('10');
    });

    test('weekly occupancy draws one point per week', async () => {
      stubFetch((url: string) => (pathOf(url) === 'occupancy' ? jsonResponse(200, successBody(occupancyWeeklyFixture)) : ok()(url)));
      renderWithProviders(<ReportsPage />);
      await screen.findByTestId('history-chart');
      fireEvent.click(screen.getAllByRole('button', { name: 'Tabla' })[0]!);
      const table = await screen.findByRole('table', { name: 'Ocupación en el período' });
      expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
    });

    test('the history table shows every CSV column', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await screen.findByTestId('history-chart');
      fireEvent.click(screen.getAllByRole('button', { name: 'Tabla' })[0]!);
      const table = await screen.findByRole('table', { name: 'Ocupación en el período' });
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
        'Período',
        'Ocupados (promedio)',
        'Disponibles (promedio)',
        'Capacidad efectiva (promedio)',
        'Ocupación',
        'Muestras',
      ]);
      const first = within(table).getAllByRole('row')[1]!;
      expect(first).toHaveTextContent('61.5');
      expect(within(first).getAllByRole('cell').at(-1)).toHaveTextContent('12');
    });

    test('the peaks table shows the samples column', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      const table = await screen.findByRole('table', { name: 'Períodos pico' });
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['#', 'Día y hora', 'Ocupación', 'Muestras']);
      expect(within(within(table).getAllByRole('row')[1]!).getAllByRole('cell').at(-1)).toHaveTextContent('96');
    });

    test('the heatmap table shows the samples under each percent', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await screen.findByTestId('heatmap-chart');
      fireEvent.click(screen.getAllByRole('button', { name: 'Tabla' })[1]!);
      const table = screen.getByRole('table', { name: 'Ocupación por día y hora' });
      expect(within(table).getAllByText('96 muestras').length).toBeGreaterThan(100);
    });

    test('filter chips are toggle buttons in a labelled group', async () => {
      stubFetch(ok());
      renderWithProviders(<ReportsPage />);
      await loadAll();
      expect(screen.getAllByRole('group', { name: 'Días' })).toHaveLength(3);
      const monday = weekdayChips(OCC).getByRole('button', { name: 'Lun' });
      expect(monday).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(monday);
      expect(monday).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(monday);
      expect(monday).toHaveAttribute('aria-pressed', 'false');
      expect(weekdayChips(PK).getByRole('button', { name: 'Lun' })).toHaveAttribute('aria-pressed', 'false');
    });
  });
});
