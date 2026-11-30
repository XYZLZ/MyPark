import { arrivalExceptionFixture } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { ArrivalExceptionsList } from './ArrivalExceptionsList';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 25, next_cursor: nextCursor } } });
const second = { ...arrivalExceptionFixture, id: '0191a2b3-ae00-7000-8000-000000000002', plate_display: 'B654321', reason: 'Cámara caída', driver_name: '' };

beforeEach(() => {
  search = '';
  window.localStorage.clear();
  usePathname.mockReturnValue('/admin/arrival-exceptions');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ArrivalExceptionsList', () => {
  test('renders rows, links to the reservation and pages', async () => {
    search = 'from=2026-12-01&to=2026-12-02';
    const fetchMock = stubFetch(page([arrivalExceptionFixture], 'next-1'), page([second]));
    renderWithProviders(<ArrivalExceptionsList />);

    expect(await screen.findByText('A123456')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/arrival-exceptions?from=2026-12-01&to=2026-12-02&limit=25');
    expect(screen.getByText('Fila en la entrada')).toBeInTheDocument();
    expect(screen.getByText('María Pérez')).toBeInTheDocument();
    expect(screen.getByText('Ana Admin')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(
      expect.arrayContaining(['Fecha', 'Reserva', 'Conductor', 'Placa', 'Motivo', 'Admin', 'Estado']),
    );
    expect(screen.getAllByRole('link', { name: '0191a2b3' })[0]).toHaveAttribute(
      'href',
      `/es-DO/admin/reservations/${arrivalExceptionFixture.reservation_id}`,
    );
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-01');

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('B654321')).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/arrival-exceptions?from=2026-12-01&to=2026-12-02&cursor=next-1&limit=25');
    expect(screen.queryByText('A123456')).not.toBeInTheDocument();
    // A deleted driver reads a dash, never an empty cell.
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('B654321'))!;
    expect(within(row).getByText('Cuenta eliminada')).toBeInTheDocument();
  });

  test('an empty list says so and an inverted range in the URL is dropped', async () => {
    search = 'from=2026-12-05&to=2026-12-01';
    const fetchMock = stubFetch(page([]));
    renderWithProviders(<ArrivalExceptionsList />);
    expect(await screen.findByText('No hay excepciones de llegada en este rango.')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/arrival-exceptions?from=2026-12-05&limit=25');
  });
});
