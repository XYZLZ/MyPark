import { groupLayout, type SpaceState, type SpaceStatus } from '@mypark/contracts';
import type { AdminSpace } from '@mypark/contracts';
import { adminLevelsFixture, adminSpacesFixture, errorBody, listBody, space, spacesFixture, successBody, validationBody } from '@mypark/contracts/fixtures';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useMemo, useSyncExternalStore } from 'react';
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
  useAdminLive: () => {
    const spaces = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => liveSpaces,
    );
    const layout = useMemo(() => groupLayout(spacesFixture.levels, [...spaces.values()]), [spaces]);
    return { status: liveStatus, spaces, layout };
  },
}));

const BASE = '/api/admin/v1/spaces';
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const calls = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const listUrls = (mock: ReturnType<typeof stubFetch>) => calls(mock, `GET ${BASE}`).map((call) => new URL(String(call[0]), 'http://x'));

type Route = Response | (() => Response);
/** Serves the list the way the server does: by code, live spaces unless `status=retired`, with `level`, `block`, `q` (a prefix), `limit` and `cursor` (the last code). */
function stubApi(rows: AdminSpace[] = adminSpacesFixture, routes: Record<string, Route> = {}) {
  let current = rows;
  return stubFetch(async (url, init) => {
    const target = new URL(url, 'http://x');
    const found = routes[`${init.method ?? 'GET'} ${target.pathname}`];
    if (found !== undefined) return typeof found === 'function' ? found() : found.clone();
    if (target.pathname === '/api/admin/v1/levels') return jsonResponse(200, listBody(adminLevelsFixture, 6));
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
    const level = target.searchParams.get('level');
    const block = target.searchParams.get('block');
    const matching = current.filter(
      (row) =>
        (status === 'retired' ? row.retired_at !== null : row.retired_at === null && (!status || row.status === status)) &&
        (!level || row.level.id === level) &&
        (!block || row.block.id === block) &&
        (!q || row.code.startsWith(q)) &&
        (!cursor || row.code > cursor),
    );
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
    expect(container.querySelectorAll('[data-skeleton]')).toHaveLength(70);
    expect(container.querySelectorAll('[data-code]')).toHaveLength(0);
    expect(dataRows()).toBe(25);

    pushFrame(adminSpacesFixture.map((row) => ({ code: row.code, state: row.status })));
    await waitFor(() => expect(container.querySelectorAll('[data-code]')).toHaveLength(70));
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

  test('the table shows level, block and kind columns', async () => {
    stubApi();
    renderWithProviders(<SpacesAdmin />);

    await screen.findByText('E001');
    for (const name of ['Nivel', 'Bloque', 'Tipo']) expect(screen.getAllByRole('columnheader', { name }).length).toBeGreaterThan(0);
    const first = within(rowOf('E001'));
    expect(first.getByText('Nivel 1')).toBeInTheDocument();
    expect(first.getByText('Bloque A')).toBeInTheDocument();
    expect(first.getByText('Accesible')).toBeInTheDocument();
    expect(within(rowOf('E002')).getByText('Estándar')).toBeInTheDocument();
  });

  describe('create and edit', () => {
    const N2B = adminLevelsFixture[1]!.blocks[1]!;
    const fillReason = (dialog: ReturnType<typeof within>) => fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: 'Ampliación del nivel' } });
    const newDialog = async () => {
      const button = await screen.findByRole('button', { name: 'Nuevo espacio' });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      return within(await screen.findByRole('dialog', { name: 'Nuevo espacio' }));
    };

    test('create sends code, block_id, kind and reason, then refreshes the list', async () => {
      const created = { ...adminSpacesFixture[0]!, code: 'E300' };
      const fetchMock = stubApi(adminSpacesFixture, { 'POST /api/admin/v1/spaces': jsonResponse(201, successBody(created)) });
      renderWithProviders(<SpacesAdmin />);
      await screen.findByText('E001');
      const reads = listUrls(fetchMock).length;

      const dialog = await newDialog();
      const code = dialog.getByLabelText('Código');
      fireEvent.change(code, { target: { value: 'e300' } });
      fireEvent.blur(code);
      await waitFor(() => expect(code).toHaveValue('E300'));
      fireEvent.change(dialog.getByLabelText('Bloque'), { target: { value: N2B.id } });
      fireEvent.click(dialog.getByRole('radio', { name: 'Accesible' }));
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Crear espacio' }));

      await waitFor(() => expect(calls(fetchMock, `POST ${BASE}`)).toHaveLength(1));
      expect(JSON.parse(String((calls(fetchMock, `POST ${BASE}`)[0]![1] as RequestInit).body))).toEqual({
        code: 'E300',
        block_id: N2B.id,
        kind: 'accessible',
        reason: 'Ampliación del nivel',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(listUrls(fetchMock).length).toBeGreaterThan(reads));
    });

    test('code_taken lands on the code field and limit_reached in the banner', async () => {
      let answer: Response = jsonResponse(409, errorBody('space.code_taken'));
      stubApi(adminSpacesFixture, { 'POST /api/admin/v1/spaces': () => answer.clone() });
      renderWithProviders(<SpacesAdmin />);
      await screen.findByText('E001');

      const dialog = await newDialog();
      fireEvent.change(dialog.getByLabelText('Código'), { target: { value: 'E001' } });
      fireEvent.change(dialog.getByLabelText('Bloque'), { target: { value: N2B.id } });
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Crear espacio' }));
      await dialog.findByText('Ese código ya existe (también cuenta un espacio retirado).');
      expect(dialog.getByLabelText('Código')).toHaveAccessibleDescription(/Ese código ya existe/);

      answer = jsonResponse(409, errorBody('layout.limit_reached', { limit: 1000 }));
      fireEvent.click(dialog.getByRole('button', { name: 'Crear espacio' }));
      expect(await dialog.findByText('Se alcanzó el límite de 1000.')).toBeInTheDocument();
    });

    test('a server validation error lands on its field', async () => {
      stubApi(adminSpacesFixture, { 'POST /api/admin/v1/spaces': jsonResponse(422, validationBody([{ field: 'code', rule: 'pattern' }])) });
      renderWithProviders(<SpacesAdmin />);
      await screen.findByText('E001');

      const dialog = await newDialog();
      fireEvent.change(dialog.getByLabelText('Código'), { target: { value: 'E300' } });
      fireEvent.change(dialog.getByLabelText('Bloque'), { target: { value: N2B.id } });
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Crear espacio' }));
      await waitFor(() => expect(dialog.getByLabelText('Código')).toHaveAttribute('aria-invalid', 'true'));
    });

    test('edit moves the block and changes the kind and never sends the code', async () => {
      const fetchMock = stubApi(adminSpacesFixture, { 'PATCH /api/admin/v1/spaces/E002': jsonResponse(200, successBody(adminSpacesFixture[1])) });
      renderWithProviders(<SpacesAdmin />);
      await screen.findByText('E002');

      chooseAction('E002', 'Editar E002');
      const dialog = within(await screen.findByRole('dialog', { name: 'Editar E002' }));
      expect(dialog.queryByLabelText('Código')).not.toBeInTheDocument();
      expect(dialog.getByLabelText('Bloque')).toHaveValue(adminSpacesFixture[1]!.block.id);
      fireEvent.change(dialog.getByLabelText('Bloque'), { target: { value: N2B.id } });
      fireEvent.click(dialog.getByRole('radio', { name: 'Accesible' }));
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(calls(fetchMock, `PATCH ${BASE}/E002`)).toHaveLength(1));
      expect(JSON.parse(String((calls(fetchMock, `PATCH ${BASE}/E002`)[0]![1] as RequestInit).body))).toEqual({
        block_id: N2B.id,
        kind: 'accessible',
        reason: 'Ampliación del nivel',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
  });

  describe('retire', () => {
    const retire = async (code: string) => {
      await screen.findByText(code);
      chooseAction(code, `Retirar ${code}`);
      const dialog = within(await screen.findByRole('dialog', { name: `Retirar ${code}` }));
      expect(dialog.getByText('Se oculta del mapa y queda en el historial. El código no se puede reutilizar.')).toBeInTheDocument();
      fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: 'Espacio dañado' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Retirar' }));
      return dialog;
    };

    test('success posts the reason, closes the dialog and moves focus to the heading', async () => {
      const fetchMock = stubApi(adminSpacesFixture, { 'POST /api/admin/v1/spaces/E012/retire': jsonResponse(200, successBody(adminSpacesFixture[11])) });
      renderWithProviders(<SpacesAdmin />);
      await retire('E012');

      await waitFor(() => expect(calls(fetchMock, `POST ${BASE}/E012/retire`)).toHaveLength(1));
      expect(JSON.parse(String((calls(fetchMock, `POST ${BASE}/E012/retire`)[0]![1] as RequestInit).body))).toEqual({ reason: 'Espacio dañado' });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Espacios' })).toHaveFocus());
    });

    test('over-cap shows the slot in lot time, held and cap', async () => {
      stubApi(adminSpacesFixture, {
        'POST /api/admin/v1/spaces/E012/retire': jsonResponse(409, errorBody('space.retire_over_cap', { slot_start: '2026-12-01T19:30:00Z', held: 3, cap: 2 })),
      });
      renderWithProviders(<SpacesAdmin />);
      const dialog = await retire('E012');
      // 19:30 UTC is 3:30 p. m. in Santo Domingo (UTC-4).
      const text = await dialog.findByText(/No se puede retirar: reservas en el tramo de/);
      expect(text).toHaveTextContent(/1 dic.*3:30.*: 3; .*2/);
      expect(text).not.toHaveTextContent('19:30');
    });

    test.each([
      ['space.occupied', 'El espacio está ocupado.'],
      ['space.last_space', 'No se puede retirar el último espacio del estacionamiento.'],
    ])('%s shows its copy in the dialog', async (code, copy) => {
      stubApi(adminSpacesFixture, { 'POST /api/admin/v1/spaces/E012/retire': jsonResponse(409, errorBody(code)) });
      renderWithProviders(<SpacesAdmin />);
      const dialog = await retire('E012');
      expect(await dialog.findByText(copy)).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  describe('filters', () => {
    test('the block options follow the chosen level and a block of another level is cleared', async () => {
      const fetchMock = stubApi();
      renderWithProviders(<SpacesAdmin />);
      await screen.findByText('E001');
      const levelOptions = () => within(screen.getByLabelText('Nivel')).getAllByRole('option').map((option) => option.textContent);
      const blockOptions = () => within(screen.getByLabelText('Bloque')).getAllByRole('option').map((option) => option.textContent);
      await waitFor(() => expect(levelOptions().length).toBeGreaterThan(1));

      // Live levels only (not the retired N5), and every live block until a level is chosen.
      expect(levelOptions()).toEqual(['Todos', 'Nivel 1', 'Nivel 2', 'Nivel 3', 'Nivel 4']);
      expect(blockOptions()).toHaveLength(1 + 8);

      const n1 = adminLevelsFixture[0]!;
      const n2 = adminLevelsFixture[1]!;
      fireEvent.change(screen.getByLabelText('Nivel'), { target: { value: n2.id } });
      await waitFor(() => expect(listUrls(fetchMock).at(-1)!.searchParams.get('level')).toBe(n2.id));
      expect(blockOptions()).toEqual(['Todos', 'Bloque A', 'Bloque B']);

      fireEvent.change(screen.getByLabelText('Bloque'), { target: { value: n2.blocks[1]!.id } });
      await waitFor(() => expect(listUrls(fetchMock).at(-1)!.searchParams.get('block')).toBe(n2.blocks[1]!.id));

      fireEvent.change(screen.getByLabelText('Nivel'), { target: { value: n1.id } });
      await waitFor(() => expect(listUrls(fetchMock).at(-1)!.searchParams.get('level')).toBe(n1.id));
      await waitFor(() => expect(screen.getByLabelText('Bloque')).toHaveValue(''));
      expect(listUrls(fetchMock).at(-1)!.searchParams.get('block')).toBeNull();
    });

    test('status=retired is sent, kept in the URL and shows read-only rows with a Retirado badge', async () => {
      const retired: AdminSpace = { ...adminSpacesFixture[4]!, retired_at: '2026-11-20T12:00:00Z' };
      const rows = adminSpacesFixture.map((row) => (row.code === retired.code ? retired : row));
      const fetchMock = stubApi(rows);
      renderWithProviders(<SpacesAdmin />);

      // Default: live only.
      await screen.findByText('E001');
      expect(screen.queryByText('E005')).not.toBeInTheDocument();
      expect(listUrls(fetchMock)[0]!.searchParams.get('status')).toBeNull();

      cleanup();
      search = 'status=retired';
      renderWithProviders(<SpacesAdmin />);
      expect(await screen.findByText('E005')).toBeInTheDocument();
      expect(listUrls(fetchMock).at(-1)!.searchParams.get('status')).toBe('retired');
      expect(dataRows()).toBe(1);
      const row = within(rowOf('E005'));
      expect(row.getByText('Retirado')).toBeInTheDocument();
      expect(row.queryByRole('button', { name: /Acciones para/ })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Estado')).toHaveValue('retired');
    });
  });
});
