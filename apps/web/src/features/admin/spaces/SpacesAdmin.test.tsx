import type { SpaceState, SpaceStatus } from '@mypark/contracts';
import { adminSpacesFixture, space, successBody } from '@mypark/contracts/fixtures';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { SpacesAdmin } from './SpacesAdmin';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

// A tiny external store stands in for the live manager: `pushFrame` is a `spaces` frame.
let liveSpaces = new Map<string, SpaceState>();
let liveStatus: 'connecting' | 'live' = 'connecting';
const listeners = new Set<() => void>();
function pushFrame(frame: { code: string; state: SpaceStatus }[]) {
  liveSpaces = new Map(liveSpaces);
  for (const item of frame) liveSpaces.set(item.code, space(item.code, item.state));
  liveStatus = 'live';
  act(() => listeners.forEach((listener) => listener()));
}
vi.mock('../live/useAdminLive', () => ({
  useAdminLive: () => ({
    status: liveStatus,
    spaces: useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => liveSpaces,
    ),
  }),
}));

const BASE = '/api/admin/v1/spaces';
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const calls = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const listUrls = (mock: ReturnType<typeof stubFetch>) => calls(mock, `GET ${BASE}`).map((call) => new URL(String(call[0]), 'http://x'));

/** Serves the list the way the server does: by code, with `status`, `q` (a prefix), `limit` and `cursor` (the last code). */
function stubApi(rows = adminSpacesFixture) {
  let current = rows;
  return stubFetch(async (url, init) => {
    const target = new URL(url, 'http://x');
    const post = /^\/api\/admin\/v1\/spaces\/(E\d{3})\/(out-of-service|in-service)$/.exec(target.pathname);
    if (init.method === 'POST' && post) {
      const status = post[2] === 'out-of-service' ? 'out_of_service' : 'free';
      current = current.map((row) => (row.code === post[1] ? { ...row, status } : row));
      return jsonResponse(200, successBody(current.find((row) => row.code === post[1])));
    }
    const status = target.searchParams.get('status');
    const q = target.searchParams.get('q')?.toUpperCase();
    const cursor = target.searchParams.get('cursor');
    const limit = Number(target.searchParams.get('limit') ?? 50);
    const matching = current.filter((row) => (!status || row.status === status) && (!q || row.code.startsWith(q)) && (!cursor || row.code > cursor));
    const items = matching.slice(0, limit);
    const next = matching.length > limit ? items[items.length - 1]!.code : null;
    return jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit, next_cursor: next } } });
  });
}

const rowOf = (code: string) => screen.getByRole('row', { name: new RegExp(`^${code}\\b`) });
/** Opens "Acciones para {code}" and clicks the item. */
function chooseAction(code: string, name: string) {
  fireEvent.click(within(rowOf(code)).getByRole('button', { name: `Acciones para ${code}` }));
  fireEvent.click(within(rowOf(code)).getByRole('button', { name }));
}
const dataRows = () => screen.getAllByRole('row').length - 1;

beforeEach(() => {
  search = '';
  liveSpaces = new Map();
  liveStatus = 'connecting';
  localStorage.clear();
  usePathname.mockReturnValue('/admin/settings/spaces');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SpacesAdmin', () => {
  test('the table pages 25 at a time and filters by status on the server', async () => {
    const fetchMock = stubApi();
    search = 'status=out_of_service';
    renderWithProviders(<SpacesAdmin />);

    // The fixture has 3 out of service: the URL filter goes to the server.
    expect(await screen.findByText('E280')).toBeInTheDocument();
    expect(dataRows()).toBe(3);
    expect(screen.queryByText('E001')).not.toBeInTheDocument();
    expect(listUrls(fetchMock)[0]!.searchParams.get('status')).toBe('out_of_service');

    cleanup();
    search = '';
    renderWithProviders(<SpacesAdmin />);
    expect(await screen.findByText('E001')).toBeInTheDocument();
    expect(dataRows()).toBe(25);
    expect(screen.queryByText('E026')).not.toBeInTheDocument();
    expect(screen.getByText('Filas 1–25')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('E026')).toBeInTheDocument();
    expect(screen.getByText('Filas 26–50')).toBeInTheDocument();
    expect(listUrls(fetchMock).at(-1)!.searchParams.get('cursor')).toBe('E025');

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'occupied' } });
    await waitFor(() => expect(listUrls(fetchMock).at(-1)!.searchParams.get('status')).toBe('occupied'));
    await waitFor(() => expect(screen.getByText('Filas 1–25')).toBeInTheDocument());
    expect(listUrls(fetchMock).at(-1)!.searchParams.get('cursor')).toBeNull();
  });

  test('spaces: the map comes from the live frame and the table from the page', async () => {
    stubApi();
    const { container } = renderWithProviders(<SpacesAdmin />);

    // No frame yet: the map waits, the table already has its first page.
    expect(await screen.findByText('E001')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-skeleton]')).toHaveLength(280);
    expect(container.querySelectorAll('[data-code]')).toHaveLength(0);
    expect(dataRows()).toBe(25);

    pushFrame(adminSpacesFixture.map((row) => ({ code: row.code, state: row.status })));
    await waitFor(() => expect(container.querySelectorAll('[data-code]')).toHaveLength(280));
    expect(container.querySelectorAll('[data-skeleton]')).toHaveLength(0);
    expect(screen.queryByText('Actualizando…')).not.toBeInTheDocument();
    expect(dataRows()).toBe(25);
  });

  test('spaces: q=e01 is sent as q=e01 and an invalid code is refused without a request', async () => {
    const fetchMock = stubApi();
    search = 'q=e01';
    renderWithProviders(<SpacesAdmin />);

    expect(await screen.findByText('E010')).toBeInTheDocument();
    expect(listUrls(fetchMock)[0]!.searchParams.get('q')).toBe('e01');
    expect(dataRows()).toBe(10);

    const before = listUrls(fetchMock).length;
    const box = screen.getByLabelText('Código');
    fireEvent.change(box, { target: { value: 'E01 ?' } });
    fireEvent.blur(box);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(listUrls(fetchMock)).toHaveLength(before);
    expect(listUrls(fetchMock).every((url) => !url.searchParams.get('q')?.includes('?'))).toBe(true);
  });

  test('taking E010 out of service posts the reason and the row shows Fuera de servicio after the spaces frame', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E010');
    expect(within(rowOf('E010')).getByText('Ocupado')).toBeInTheDocument();
    chooseAction('E010', 'Fuera de servicio E010');

    const dialog = await screen.findByRole('dialog');
    // Occupied space: the vehicle can leave, nothing is cancelled.
    expect(within(dialog).getByText(/El vehículo podrá salir normalmente\./)).toBeInTheDocument();
    expect(within(dialog).getByText(/Las reservas existentes no se cancelan/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Barrera dañada' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fuera de servicio' }));

    await waitFor(() => expect(calls(fetchMock, `POST ${BASE}/E010/out-of-service`)).toHaveLength(1));
    expect(JSON.parse(String((calls(fetchMock, `POST ${BASE}/E010/out-of-service`)[0]![1] as RequestInit).body))).toEqual({
      reason: 'Barrera dañada',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    pushFrame([{ code: 'E010', state: 'out_of_service' }]);
    await waitFor(() => expect(within(rowOf('E010')).getByText('Fuera de servicio')).toBeInTheDocument());
    fireEvent.click(within(rowOf('E010')).getByRole('button', { name: 'Acciones para E010' }));
    expect(within(rowOf('E010')).getByRole('button', { name: 'Volver a servicio E010' })).toBeInTheDocument();
  });

  test('back in service asks for a reason and says the sensor decides', async () => {
    const fetchMock = stubApi();
    search = 'status=out_of_service';
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E280');
    chooseAction('E280', 'Volver a servicio E280');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/última lectura del sensor/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver a servicio' }));
    expect(await within(dialog).findByText('Debe tener al menos 3 caracteres.')).toBeInTheDocument();
    expect(calls(fetchMock, `POST ${BASE}/E280/in-service`)).toHaveLength(0);
  });

  test('sensor differing from status is shown as text', async () => {
    const rows = adminSpacesFixture.map((row) => (row.code === 'E100' ? { ...row, status: 'free' as const, sensor_state: 'occupied' as const } : row));
    stubApi(rows);
    search = 'q=E10';
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E100');
    expect(within(rowOf('E100')).getByText('Sensor: Ocupado')).toBeInTheDocument();
    expect(within(rowOf('E101')).queryByText(/Sensor:/)).not.toBeInTheDocument();
  });
});
