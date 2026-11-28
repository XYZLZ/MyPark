import { adminLevelsFixture, errorBody, listBody, successBody, validationBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { LevelsPage } from './LevelsPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const N1 = adminLevelsFixture[0]!;
const BLOCK_A = N1.blocks[0]!;

type Route = Response | (() => Response);
/** Routes by method and path; the levels list answers the fixture unless a route says otherwise. */
function stubApi(routes: Record<string, Route> = {}) {
  return stubFetch(async (url, init) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    const found = routes[key];
    if (found !== undefined) return typeof found === 'function' ? found() : found.clone();
    if (key === 'GET /api/admin/v1/levels') return jsonResponse(200, listBody(adminLevelsFixture, 6));
    return jsonResponse(500, errorBody('internal.unexpected'));
  });
}
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const calls = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

async function section(name: string) {
  return within(await screen.findByRole('region', { name }));
}

describe('LevelsPage', () => {
  test('shows each level with its blocks, ranges and live spaces', async () => {
    stubApi();
    renderWithProviders(<LevelsPage />);

    const n1 = await section('Nivel 1 · N1');
    expect(n1.getByText('70 espacios activos')).toBeInTheDocument();
    const rows = n1.getAllByRole('row');
    expect(within(rows[1]!).getByText('Bloque A')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('E001–E035')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('E036–E070')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Niveles y bloques' })).toBeInTheDocument();
  });

  test('retired levels and blocks are hidden until "Mostrar retirados" and carry no actions', async () => {
    const withRetiredBlock = adminLevelsFixture.map((level) =>
      level.code === 'N2'
        ? {
            ...level,
            blocks: [
              ...level.blocks,
              { ...level.blocks[0]!, id: 'b-retired', code: 'Z', name: 'Bloque Z', retired_at: '2026-11-20T12:00:00Z', live_spaces: 0, first_code: null, last_code: null },
            ],
          }
        : level,
    );
    stubApi({ 'GET /api/admin/v1/levels': jsonResponse(200, listBody(withRetiredBlock, 6)) });
    renderWithProviders(<LevelsPage />);

    await section('Nivel 1 · N1');
    expect(screen.queryByRole('region', { name: 'Nivel 5 · N5' })).not.toBeInTheDocument();
    expect(screen.queryByText('Bloque Z')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar retirados' }));

    const n5 = await section('Nivel 5 · N5');
    expect(n5.getByText('Retirado')).toBeInTheDocument();
    expect(n5.queryByRole('button', { name: /Editar|Retirar|Nuevo bloque/ })).not.toBeInTheDocument();
    const n2 = await section('Nivel 2 · N2');
    const retiredRow = n2.getByText('Bloque Z').closest('tr')!;
    expect(within(retiredRow).getByText('Sin espacios')).toBeInTheDocument();
    expect(within(retiredRow).getByText('Retirado')).toBeInTheDocument();
    expect(within(retiredRow).queryByRole('button')).not.toBeInTheDocument();
  });

  test('creating a block sends level_id and the code as typed, then refreshes the tree', async () => {
    const mock = stubApi({ 'POST /api/admin/v1/blocks': jsonResponse(201, successBody({ ...BLOCK_A, code: 'C', name: 'Bloque C' })) });
    renderWithProviders(<LevelsPage />);

    const n1 = await section('Nivel 1 · N1');
    fireEvent.click(n1.getByRole('button', { name: 'Nuevo bloque' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nuevo bloque en Nivel 1' });
    fireEvent.change(within(dialog).getByLabelText('Código'), { target: { value: 'c' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Bloque C' } });
    fireEvent.change(within(dialog).getByLabelText('Orden'), { target: { value: '3' } });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Ampliación del nivel' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear bloque' }));

    await waitFor(() => expect(calls(mock, 'POST /api/admin/v1/blocks')).toHaveLength(1));
    expect(bodyOf(calls(mock, 'POST /api/admin/v1/blocks')[0]!)).toEqual({
      level_id: N1.id,
      code: 'c',
      name: 'Bloque C',
      sort: 3,
      reason: 'Ampliación del nivel',
    });
    await waitFor(() => expect(calls(mock, 'GET /api/admin/v1/levels')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  test('editing a level never sends the code', async () => {
    const mock = stubApi({ [`PATCH /api/admin/v1/levels/${N1.id}`]: jsonResponse(200, successBody(N1)) });
    renderWithProviders(<LevelsPage />);

    const n1 = await section('Nivel 1 · N1');
    fireEvent.click(n1.getByRole('button', { name: 'Editar nivel Nivel 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar nivel Nivel 1' });
    expect(within(dialog).queryByLabelText('Código')).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Sótano' } });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Renombrar el nivel' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(calls(mock, `PATCH /api/admin/v1/levels/${N1.id}`)).toHaveLength(1));
    expect(bodyOf(calls(mock, `PATCH /api/admin/v1/levels/${N1.id}`)[0]!)).toEqual({ name: 'Sótano', sort: 1, reason: 'Renombrar el nivel' });
  });

  test('a taken code lands on the code field and the limit message carries the limit', async () => {
    stubApi({
      'POST /api/admin/v1/levels': jsonResponse(409, errorBody('level.code_taken')),
      'POST /api/admin/v1/blocks': jsonResponse(409, errorBody('layout.limit_reached', { limit: 20 })),
    });
    renderWithProviders(<LevelsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Nuevo nivel' }));
    let dialog = await screen.findByRole('dialog', { name: 'Nuevo nivel' });
    fireEvent.change(within(dialog).getByLabelText('Código'), { target: { value: 'N1' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Otro' } });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Duplicado a propósito' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear nivel' }));
    const codeField = await within(dialog).findByLabelText('Código');
    await waitFor(() => expect(codeField).toBeInvalid());
    expect(within(dialog).getByText('Ese código de nivel ya existe (también cuenta un nivel retirado).')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));

    const n1 = await section('Nivel 1 · N1');
    fireEvent.click(n1.getByRole('button', { name: 'Nuevo bloque' }));
    dialog = await screen.findByRole('dialog', { name: 'Nuevo bloque en Nivel 1' });
    fireEvent.change(within(dialog).getByLabelText('Código'), { target: { value: 'C' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Bloque C' } });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Ampliación del nivel' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear bloque' }));
    expect(await within(dialog).findByText('Se alcanzó el límite de 20.')).toBeInTheDocument();
  });

  test('server field errors land on their fields', async () => {
    stubApi({ 'POST /api/admin/v1/levels': jsonResponse(422, validationBody([{ field: 'code', rule: 'pattern' }])) });
    renderWithProviders(<LevelsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Nuevo nivel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nuevo nivel' });
    fireEvent.change(within(dialog).getByLabelText('Código'), { target: { value: 'N9' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Nivel 9' } });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Nuevo nivel del lote' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear nivel' }));

    await waitFor(() => expect(within(dialog).getByLabelText('Código')).toBeInvalid());
    expect(within(dialog).getByText('El formato no es válido.')).toBeInTheDocument();
  });

  test('a 409 level.not_empty shows the error in the retire dialog', async () => {
    const mock = stubApi({ [`POST /api/admin/v1/levels/${N1.id}/retire`]: jsonResponse(409, errorBody('level.not_empty')) });
    renderWithProviders(<LevelsPage />);

    const n1 = await section('Nivel 1 · N1');
    fireEvent.click(n1.getByRole('button', { name: 'Retirar nivel Nivel 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Retirar nivel' });
    expect(within(dialog).getByText(/Solo se puede retirar si no tiene espacios activos/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Ya no se usa el nivel' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retirar' }));

    expect(await within(dialog).findByText('No se puede retirar: el nivel todavía tiene espacios.')).toBeInTheDocument();
    expect(bodyOf(calls(mock, `POST /api/admin/v1/levels/${N1.id}/retire`)[0]!)).toEqual({ reason: 'Ya no se usa el nivel' });
  });

  test('retiring a block closes the dialog and reads the tree again', async () => {
    const mock = stubApi({ [`POST /api/admin/v1/blocks/${BLOCK_A.id}/retire`]: jsonResponse(200, successBody({ ...BLOCK_A, retired_at: '2026-11-28T12:00:00Z' })) });
    renderWithProviders(<LevelsPage />);

    const n1 = await section('Nivel 1 · N1');
    fireEvent.click(n1.getByRole('button', { name: 'Retirar bloque Bloque A' }));
    const dialog = await screen.findByRole('dialog', { name: 'Retirar bloque' });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Bloque sin uso' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retirar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(calls(mock, 'GET /api/admin/v1/levels')).toHaveLength(2));
  });

  test('a failed load offers a retry', async () => {
    stubApi({ 'GET /api/admin/v1/levels': jsonResponse(429, errorBody('rate_limit.exceeded', { retry_after_seconds: 5 })) });
    renderWithProviders(<LevelsPage />);

    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});
