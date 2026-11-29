import { ALERT_KINDS } from '@mypark/contracts';
import { alertListFixture, alertResolvedListFixture, errorBody } from '@mypark/contracts/fixtures';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { mockViewport } from '@/testing/media';
import { renderWithProviders } from '@/testing/render';
import { alertTitleKey } from './alert-copy';
import { adminKeys } from '../keys';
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
  test('alertTitleKey maps every kind and refund_failed reason; an unknown reason falls back to the kind title', () => {
    for (const kind of ALERT_KINDS) expect(alertTitleKey(kind, null)).toMatch(/^admin\.alerts\.kinds\./);
    const keys = ['max_attempts', 'finalize_failed', 'apply_failed', 'duplicate_charge', 'orphan_charge', 'gateway_inconsistent'].map((r) =>
      alertTitleKey('refund_failed', r),
    );
    expect(new Set(keys).size).toBe(6);
    expect(alertTitleKey('refund_failed', 'something_new')).toBe(alertTitleKey('refund_failed', null));
    expect(alertTitleKey('space_unassigned', 'no_space')).toBe('admin.alerts.kinds.spaceUnassigned');
    expect(alertTitleKey('space_unassigned', 'no_accessible_space')).toBe('admin.alerts.kinds.spaceUnassignedAccessible');
    expect(alertTitleKey('space_unassigned', 'something_new')).toBe('admin.alerts.kinds.spaceUnassigned');
    expect(alertTitleKey('stay_overrun', 'duplicate_charge')).toBe(alertTitleKey('stay_overrun', null));
  });
});

let client: QueryClient;
function Probe() {
  const current = useQueryClient();
  useEffect(() => {
    client = current;
  }, [current]);
  return null;
}

const dataRows = () => screen.getAllByRole('row').slice(1);

describe('AlertsList', () => {
  test('the open view is a table with a Tipo column in server order; the kind filter resets paging', async () => {
    const fetchMock = stubFetch(page(alertListFixture), page([alertListFixture[2]]));
    renderWithProviders(<AlertsList />);

    expect(await screen.findByRole('link', { name: /Cobro duplicado sin reembolso/ })).toHaveAttribute(
      'href',
      `/es-DO/admin/alerts/${alertListFixture[0]!.id}`,
    );
    const url = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(url.pathname).toBe('/api/admin/v1/reconciliation');
    expect(url.searchParams.get('state')).toBe('open');
    expect(url.searchParams.get('limit')).toBe('25');
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual(['Tipo', 'Motivo', 'Abierta']);
    // One flat table: no group headings, and the rows keep the order the server sent.
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    const kinds = ['Reembolsos fallidos', 'Reservas sin entrada', 'Estadías excedidas', 'Desvío de sensores', 'Reservas sin espacio'];
    expect(dataRows().map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual(kinds);
    expect(screen.getByText('Reserva que no pudo entrar')).toBeInTheDocument();
    expect(screen.queryByText(/Resuelta (por|automáticamente)/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'stay_overrun' } });

    await waitFor(() => expect(dataRows()).toHaveLength(1));
    const second = new URL(String(fetchMock.mock.calls[1]![0]), 'http://x');
    expect(second.searchParams.get('kind')).toBe('stay_overrun');
    expect(second.searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Filas 1–1')).toBeInTheDocument();
  });

  test('Resueltas shows the resolver email, or Resuelta automáticamente for an automatic one', async () => {
    search = 'state=resolved';
    const fetchMock = stubFetch(page(alertResolvedListFixture));
    renderWithProviders(<AlertsList />);

    expect(await screen.findByText('Resuelta automáticamente')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[0]![0]), 'http://x').searchParams.get('state')).toBe('resolved');
    expect(screen.getByText(/Resuelta por admin@mypark\.example/)).toBeInTheDocument();
    expect(screen.getByText(/Resuelta por admin@mypark\.example/).className).toMatch(/break-words/);
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Tipo', 'Motivo', 'Abierta', 'Resuelta']);
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('the state tabs write state to the URL', async () => {
    stubFetch(page(alertListFixture), page(alertResolvedListFixture));
    renderWithProviders(<AlertsList />);
    await screen.findByRole('link', { name: /Cobro duplicado/ });
    expect(screen.getByRole('button', { name: 'Abiertas' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Resueltas' }));

    expect(router.replace).toHaveBeenCalledWith('/admin/alerts?state=resolved');
    expect(await screen.findByText('Resuelta automáticamente')).toBeInTheDocument();
  });

  test('the kind filter updates the URL and refetches with kind', async () => {
    const fetchMock = stubFetch(page(alertListFixture), page([alertListFixture[2]]));
    renderWithProviders(<AlertsList />);
    await screen.findByRole('link', { name: /Cobro duplicado/ });

    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'stay_overrun' } });

    expect(router.replace).toHaveBeenCalledWith('/admin/alerts?kind=stay_overrun');
    await screen.findByText('Estadía que excedió el tiempo');
    const second = new URL(String(fetchMock.mock.calls[1]![0]), 'http://x');
    expect(second.searchParams.get('kind')).toBe('stay_overrun');
    await waitFor(() => expect(dataRows()).toHaveLength(1));
  });

  test('Siguiente shows the next page and Anterior goes back', async () => {
    const fetchMock = stubFetch(page([alertListFixture[0]], 'n1'), page([alertListFixture[3]]));
    renderWithProviders(<AlertsList />);
    await screen.findByText('Cobro duplicado sin reembolso');

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByText('Los sensores no coinciden con el conteo')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'http://x').searchParams.get('cursor')).toBe('n1');
    expect(screen.queryByText('Cobro duplicado sin reembolso')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByText('Cobro duplicado sin reembolso')).toBeInTheDocument();
  });

  test('an alerts frame (invalidating alertsAll) refetches the shown page', async () => {
    const fetchMock = stubFetch(page([alertListFixture[0]], 'n1'), page([alertListFixture[3]]), page([alertListFixture[3], alertListFixture[2]]));
    renderWithProviders(
      <>
        <Probe />
        <AlertsList />
      </>,
    );
    await screen.findByText('Cobro duplicado sin reembolso');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await screen.findByText('Los sensores no coinciden con el conteo');

    await client.invalidateQueries({ queryKey: adminKeys.alertsAll });

    expect(await screen.findByText('Estadía que excedió el tiempo')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[2]![0]), 'http://x').searchParams.get('cursor')).toBe('n1');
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

  test('below md the alerts are cards with visible labels', async () => {
    mockViewport(360);
    stubFetch(page(alertListFixture));
    renderWithProviders(<AlertsList />);
    const link = await screen.findByRole('link', { name: /Cobro duplicado/ });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = link.closest('li')!;
    expect(within(card).getByText('Tipo', { selector: 'dt' })).toBeVisible();
    expect(within(card).getByText('Reembolsos fallidos')).toBeInTheDocument();
    expect(card.querySelector('[aria-hidden="true"]')).toBeNull();
  });
});
