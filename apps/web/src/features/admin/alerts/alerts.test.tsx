import { ALERT_KINDS } from '@mypark/contracts';
import { alertListFixture, alertResolvedListFixture, errorBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { alertTitleKey, groupAlerts } from './alert-copy';
import { AlertsList } from './AlertsList';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

beforeEach(() => {
  search = '';
  window.localStorage.clear();
  usePathname.mockReturnValue('/admin/alerts');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('alert-copy', () => {
  test('groupAlerts orders refund_failed, reservation_unadmitted, stay_overrun, sensor_drift and drops empty groups', () => {
    const [refund, unadmitted, overrun, drift] = alertListFixture;
    const shuffled = [drift!, overrun!, unadmitted!, refund!, { ...refund!, id: 'second' }];
    expect(groupAlerts(shuffled).map((g) => [g.kind, g.rows.length])).toEqual([
      ['refund_failed', 2],
      ['reservation_unadmitted', 1],
      ['stay_overrun', 1],
      ['sensor_drift', 1],
    ]);
    expect(groupAlerts([drift!, refund!]).map((g) => g.kind)).toEqual(['refund_failed', 'sensor_drift']);
    expect(groupAlerts([])).toEqual([]);
  });

  test('alertTitleKey maps every kind and refund_failed reason; an unknown reason falls back to the kind title', () => {
    for (const kind of ALERT_KINDS) expect(alertTitleKey(kind, null)).toMatch(/^admin\.alerts\.kinds\./);
    const keys = ['max_attempts', 'finalize_failed', 'apply_failed', 'duplicate_charge', 'orphan_charge', 'gateway_inconsistent'].map((r) =>
      alertTitleKey('refund_failed', r),
    );
    expect(new Set(keys).size).toBe(6);
    expect(alertTitleKey('refund_failed', 'something_new')).toBe(alertTitleKey('refund_failed', null));
    expect(alertTitleKey('stay_overrun', 'duplicate_charge')).toBe(alertTitleKey('stay_overrun', null));
  });
});

describe('AlertsList', () => {
  test('lists the open fixture grouped by kind with counts', async () => {
    const fetchMock = stubFetch(page(alertListFixture));
    renderWithProviders(<AlertsList />);

    expect(await screen.findByRole('heading', { level: 2, name: /Reembolsos fallidos/ })).toBeInTheDocument();
    const url = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(url.pathname).toBe('/api/admin/v1/reconciliation');
    expect(url.searchParams.get('state')).toBe('open');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(4);
    expect(screen.getByRole('heading', { level: 2, name: /Reembolsos fallidos.*1/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Cobro duplicado sin reembolso/ })).toHaveAttribute(
      'href',
      `/es-DO/admin/alerts/${alertListFixture[0]!.id}`,
    );
    expect(screen.getByText('Reserva que no pudo entrar')).toBeInTheDocument();
    expect(screen.queryByText(/Resuelta (por|automáticamente)/)).not.toBeInTheDocument();
  });

  test('Resueltas shows the resolver email, or Resuelta automáticamente for an automatic one', async () => {
    search = 'state=resolved';
    const fetchMock = stubFetch(page(alertResolvedListFixture));
    renderWithProviders(<AlertsList />);

    expect(await screen.findByText('Resuelta automáticamente')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[0]![0]), 'http://x').searchParams.get('state')).toBe('resolved');
    expect(screen.getByText(/Resuelta por admin@mypark\.example/)).toBeInTheDocument();
    expect(screen.getByText(/Resuelta por admin@mypark\.example/).className).toMatch(/break-words/);
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('the state tabs write state to the URL', async () => {
    stubFetch(page(alertListFixture), page(alertResolvedListFixture));
    renderWithProviders(<AlertsList />);
    await screen.findAllByRole('heading', { level: 2 });
    expect(screen.getByRole('button', { name: 'Abiertas' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Resueltas' }));

    expect(router.replace).toHaveBeenCalledWith('/admin/alerts?state=resolved');
    expect(await screen.findByText('Resuelta automáticamente')).toBeInTheDocument();
  });

  test('the kind filter updates the URL and refetches with kind', async () => {
    const fetchMock = stubFetch(page(alertListFixture), page([alertListFixture[2]]));
    renderWithProviders(<AlertsList />);
    await screen.findAllByRole('heading', { level: 2 });

    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'stay_overrun' } });

    expect(router.replace).toHaveBeenCalledWith('/admin/alerts?kind=stay_overrun');
    await screen.findByText('Estadía que excedió el tiempo');
    const second = new URL(String(fetchMock.mock.calls[1]![0]), 'http://x');
    expect(second.searchParams.get('kind')).toBe('stay_overrun');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
  });

  test('Cargar más appends the next page', async () => {
    const fetchMock = stubFetch(page([alertListFixture[0]], 'n1'), page([alertListFixture[3]]));
    renderWithProviders(<AlertsList />);
    await screen.findByText('Cobro duplicado sin reembolso');

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));

    expect(await screen.findByText('Los sensores no coinciden con el conteo')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'http://x').searchParams.get('cursor')).toBe('n1');
  });

  test('empty and error states', async () => {
    stubFetch(page([]));
    const first = renderWithProviders(<AlertsList />);
    expect(await screen.findByText('No hay alertas abiertas')).toBeInTheDocument();
    first.unmount();

    search = 'state=resolved';
    stubFetch(page([]));
    const second = renderWithProviders(<AlertsList />);
    expect(await screen.findByText('No hay alertas resueltas')).toBeInTheDocument();
    second.unmount();

    search = '';
    stubFetch(jsonResponse(422, errorBody('validation.failed')));
    renderWithProviders(<AlertsList />);
    expect(await screen.findByText('No se pudieron cargar las alertas.')).toBeInTheDocument();
    expect(within(document.body).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  test('alert rows stack below 640 px', async () => {
    stubFetch(page(alertListFixture));
    renderWithProviders(<AlertsList />);
    const link = await screen.findByRole('link', { name: /Cobro duplicado/ });
    const row = link.closest('li')!;
    expect(row.className).toMatch(/flex-col/);
    expect(row.className).toMatch(/sm:flex-row/);
  });
});
