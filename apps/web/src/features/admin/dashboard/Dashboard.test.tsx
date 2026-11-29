import type { AdminDashboard } from '@mypark/contracts';
import {
  adminDashboardFixture,
  adminReservationFixture,
  availabilityReducedFixture,
  errorBody,
  spacesFullEventFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { resetAdminLiveForTests } from '@/features/admin/live/useAdminLive';
import { FakeEventSource } from '@/testing/event-source';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { Dashboard } from './Dashboard';

const PLATES = ['A729384', 'T518273', 'K632719', 'P401827', 'L965710', 'B100200', 'C300400', 'D500600'];

/** Eight recent reservations, one cancelled, all created on the same day. */
const recent = PLATES.map((plate, i) => ({
  ...adminReservationFixture,
  id: `0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a${String(i).padStart(2, '0')}`,
  plate_display: plate,
  status: i === 3 ? ('cancelled' as const) : ('confirmed' as const),
  created_at: `2026-11-30T1${i}:24:00Z`,
}));

function dashboard(overrides: Partial<AdminDashboard> = {}): AdminDashboard {
  return {
    ...adminDashboardFixture,
    availability: { ...availabilityReducedFixture, effective_holds: 3 },
    recent_reservations: recent,
    ...overrides,
  };
}

const RESERVATIONS_HREF = '/es-DO/admin/reservations';

const kpi = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement as HTMLElement;

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  resetAdminLiveForTests();
  FakeEventSource.instances = [];
});

describe('Dashboard', () => {
  test('loading skeleton, then KPIs from the fixture: 280 total, % from effective_capacity', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);

    expect(screen.getByRole('status', { name: 'Cargando el panel…' })).toBeInTheDocument();

    expect(await screen.findByRole('heading', { level: 1, name: adminDashboardFixture.lot.name })).toBeInTheDocument();
    expect(screen.getByText(/Abierto 24 horas/)).toBeInTheDocument();
    expect(kpi('Total de espacios')).toHaveTextContent('280');
    // 211 / 277 effective = 76 % (211 / 280 would be 75 %).
    expect(kpi('Disponibles')).toHaveTextContent('211');
    expect(kpi('Disponibles')).toHaveTextContent('76%');
    expect(kpi('Ocupados')).toHaveTextContent('66');
    expect(kpi('Ocupados')).toHaveTextContent('24%');
    expect(kpi('Reservas activas')).toHaveTextContent('4');
    expect(screen.getByRole('link', { name: 'Ver reservas activas' })).toHaveAttribute('href', RESERVATIONS_HREF);
  });

  test('live availability frame updates Disponibles without refetch', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    // No `open()`: that would invalidate the dashboard and refetch it.
    act(() => {
      FakeEventSource.latest().emit('availability', { ...availabilityReducedFixture, available: 200, occupied: 77, version: 121 });
    });

    expect(kpi('Disponibles')).toHaveTextContent('200');
    expect(kpi('Disponibles')).toHaveTextContent('72%');
    expect(kpi('Ocupados')).toHaveTextContent('77');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('map draws no reserved bay without reserved spaces; badge reads "3 reservados"', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    act(() => {
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });

    const map = screen.getByRole('region', { name: /mapa/i });
    const states = new Set(Array.from(map.querySelectorAll('[data-state]'), (cell) => cell.getAttribute('data-state')));
    expect(map.querySelectorAll('[data-state]')).toHaveLength(70);
    expect([...states].sort()).toEqual(['free', 'occupied']);
    // The out-of-service spaces E278..E280 are on the last level.
    fireEvent.click(screen.getByRole('tab', { name: /^Nivel 4/ }));
    expect(map.querySelectorAll('[data-state="out_of_service"]')).toHaveLength(3);
    expect(map.innerHTML).not.toMatch(/reserved|reservad/i);

    const section = screen.getByRole('heading', { name: 'Mapa del parqueo' }).closest('section') as HTMLElement;
    const legend = within(section).getAllByRole('listitem').map((item) => item.textContent?.replace('×', ''));
    expect(legend).toEqual(['Disponible', 'Ocupado', 'Reservado', 'Fuera de servicio', 'Accesible']);
    expect(within(section).getByText('3 reservados')).toBeInTheDocument();
  });

  test('recent reservations list 8 rows with plate, time, pill and "Ver todas" link', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    const section = screen.getByRole('heading', { name: 'Reservas recientes' }).closest('section') as HTMLElement;
    const rows = within(section).getAllByRole('listitem');
    expect(rows).toHaveLength(8);
    expect(rows[0]).toHaveTextContent('A729384');
    expect(rows[0]!.querySelector('time')).toHaveAttribute('dateTime', recent[0]!.created_at);
    expect(rows[0]).toHaveTextContent('Confirmada');
    expect(rows[3]).toHaveTextContent('Cancelada');
    expect(within(section).getByRole('link', { name: 'Ver todas' })).toHaveAttribute('href', RESERVATIONS_HREF);
  });

  test('camera tiles are 4 placeholders, no images', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    const section = screen.getByRole('heading', { name: 'Cámaras' }).closest('section') as HTMLElement;
    expect(within(section).getAllByRole('listitem').map((tile) => tile.textContent)).toEqual([
      'Cámara 1 · Fase 2',
      'Cámara 2 · Fase 2',
      'Cámara 3 · Fase 2',
      'Cámara 4 · Fase 2',
    ]);
    expect(section.querySelector('img, video, picture')).toBeNull();
  });

  test('system card: worker down shows text + icon; p50 null shows "sin datos"', async () => {
    const system = {
      ...adminDashboardFixture.system,
      worker: { status: 'down' as const, last_seen_at: '2026-11-15T14:40:00Z' },
      event_latency_p50_ms: null,
    };
    stubFetch(jsonResponse(200, successBody(dashboard({ system }))));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    const section = screen.getByRole('heading', { name: 'Sistema' }).closest('section') as HTMLElement;
    const worker = within(section).getByText('Worker', { selector: 'dt' }).parentElement as HTMLElement;
    expect(worker).toHaveTextContent('Caído');
    expect(worker.querySelector('svg[data-status="down"]')).not.toBeNull();
    expect(within(section).getByText('Simulador', { selector: 'dt' }).parentElement).toHaveTextContent('Sin datos');
    expect(within(section).getByText('API', { selector: 'dt' }).parentElement).toHaveTextContent('En línea');
    expect(within(section).getByText('Tiempo de respuesta (p50)', { selector: 'dt' }).parentElement).toHaveTextContent('sin datos');
    expect(within(section).getByText(/Última actualización/)).toBeInTheDocument();
  });

  test('error state with retry when the dashboard fails', async () => {
    const fetchMock = stubFetch(jsonResponse(404, errorBody('http.not_found')), jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);

    expect(await screen.findByRole('heading', { name: 'No se pudo cargar el panel.' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('heading', { level: 1, name: adminDashboardFixture.lot.name })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('history toggles between the chart and the table', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    const chartButton = screen.getByRole('button', { name: 'Gráfico' });
    expect(chartButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tabla' }));
    await waitFor(() => expect(screen.getByRole('table')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Tabla' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('row')).toHaveLength(adminDashboardFixture.history_today.length + 1);
  });

  test('grid classes: 1 column base, 12 at xl, min-w-0 on cells', async () => {
    stubFetch(jsonResponse(200, successBody(dashboard())));
    renderWithProviders(<Dashboard />);
    await screen.findByRole('heading', { level: 1 });

    const grid = screen.getByTestId('dashboard-grid');
    expect(grid).toHaveClass('grid', 'grid-cols-1', 'md:grid-cols-2', 'xl:grid-cols-12');
    const cells = Array.from(grid.children);
    expect(cells).toHaveLength(9);
    for (const cell of cells) expect(cell).toHaveClass('min-w-0');
    for (const cell of cells.slice(0, 4)) expect(cell).toHaveClass('xl:col-span-3');
    const map = screen.getByRole('heading', { name: 'Mapa del parqueo' }).closest('section');
    expect(map).toHaveClass('md:col-span-2', 'xl:col-span-8');
  });
});
