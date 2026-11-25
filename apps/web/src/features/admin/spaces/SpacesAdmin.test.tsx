import type { SpaceState } from '@mypark/contracts';
import { adminSpacesFixture, successBody } from '@mypark/contracts/fixtures';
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
const listeners = new Set<() => void>();
function pushFrame(frame: SpaceState[]) {
  liveSpaces = new Map(liveSpaces);
  for (const space of frame) liveSpaces.set(space.code, space);
  act(() => listeners.forEach((listener) => listener()));
}
vi.mock('../live/useAdminLive', () => ({
  useAdminLive: () => ({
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

/** Serves the list from `rows` and answers the service POSTs with the updated space. */
function stubApi(rows = adminSpacesFixture) {
  let current = rows;
  return stubFetch(async (url, init) => {
    const path = new URL(url, 'http://x').pathname;
    const post = /^\/api\/admin\/v1\/spaces\/(E\d{3})\/(out-of-service|in-service)$/.exec(path);
    if (init.method === 'POST' && post) {
      const status = post[2] === 'out-of-service' ? 'out_of_service' : 'free';
      current = current.map((row) => (row.code === post[1] ? { ...row, status } : row));
      return jsonResponse(200, successBody(current.find((row) => row.code === post[1])));
    }
    return jsonResponse(200, successBody(current));
  });
}

const rowOf = (code: string) => screen.getByRole('row', { name: new RegExp(`^${code}\\b`) });

beforeEach(() => {
  search = '';
  liveSpaces = new Map();
  usePathname.mockReturnValue('/admin/settings/spaces');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SpacesAdmin', () => {
  test('lists 280 spaces; filter by status', async () => {
    stubApi();
    search = 'status=out_of_service';
    renderWithProviders(<SpacesAdmin />);

    // The fixture has 3 out of service: the URL filter applies on load.
    expect(await screen.findByText('E280')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(1 + 3);
    expect(screen.queryByText('E001')).not.toBeInTheDocument();

    cleanup();
    search = '';
    renderWithProviders(<SpacesAdmin />);
    expect(await screen.findByText('E001')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(1 + 280);

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'occupied' } });
    expect(screen.getAllByRole('row')).toHaveLength(1 + 66);
  });

  test('taking E010 out of service posts the reason and the row shows Fuera de servicio after the spaces frame', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E010');
    expect(within(rowOf('E010')).getByText('Ocupado')).toBeInTheDocument();
    fireEvent.click(within(rowOf('E010')).getByRole('button', { name: 'Fuera de servicio E010' }));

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
    expect(within(rowOf('E010')).getByRole('button', { name: 'Volver a servicio E010' })).toBeInTheDocument();
  });

  test('back in service asks for a reason and says the sensor decides', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E280');
    fireEvent.click(within(rowOf('E280')).getByRole('button', { name: 'Volver a servicio E280' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/última lectura del sensor/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver a servicio' }));
    expect(await within(dialog).findByText('Debe tener al menos 3 caracteres.')).toBeInTheDocument();
    expect(calls(fetchMock, `POST ${BASE}/E280/in-service`)).toHaveLength(0);
  });

  test('sensor differing from status is shown as text', async () => {
    const rows = adminSpacesFixture.map((row) => (row.code === 'E100' ? { ...row, status: 'free' as const, sensor_state: 'occupied' as const } : row));
    stubApi(rows);
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E100');
    expect(within(rowOf('E100')).getByText('Sensor: Ocupado')).toBeInTheDocument();
    expect(within(rowOf('E101')).queryByText(/Sensor:/)).not.toBeInTheDocument();
  });
});
