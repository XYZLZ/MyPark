import { errorBody, occupancyHistoryFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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

const ok = () => jsonResponse(200, successBody(occupancyHistoryFixture));
const urlOf = (mock: ReturnType<typeof stubFetch>, call = 0) => new URL(String(mock.mock.calls[call]![0]), 'http://x');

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
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(urlOf(fetchMock, 1).searchParams.get('from')).toBe('2026-11-20');

    router.replace.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Personalizado' }));
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-10' } });
    expect(router.replace).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a 429 shows the wait from Retry-After inline, with a retry button', async () => {
    const fetchMock = stubFetch(jsonResponse(429, errorBody('rate_limit.exceeded'), { 'Retry-After': '30' }), ok());
    renderWithProviders(<ReportsPage />);

    expect(await screen.findByText('Demasiados intentos. Inténtalo de nuevo en 30 s.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('history-chart')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('the chart and table toggle shows the same buckets as a table', async () => {
    stubFetch(ok());
    renderWithProviders(<ReportsPage />);
    await screen.findByTestId('history-chart');
    fireEvent.click(screen.getByRole('button', { name: 'Tabla' }));
    expect(screen.getByRole('table').querySelectorAll('tbody tr')).toHaveLength(4);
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
