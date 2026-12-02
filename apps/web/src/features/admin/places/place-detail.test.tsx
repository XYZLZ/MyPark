import type { OverflowPass, OverflowPlace } from '@mypark/contracts';
import { errorBody, overflowPassFixture, overflowPlacesFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { PlaceDetail } from './PlaceDetail';

const [PLAZA, , ATARAZANA] = overflowPlacesFixture as [OverflowPlace, OverflowPlace, OverflowPlace];
const PLACES = '/api/admin/v1/overflow-places';
const INSIDE_PASS: OverflowPass = { ...overflowPassFixture, id: '0191a2b3-5a5a-7b00-8c00-0000000000a2', plate_display: 'B654321', status: 'inside', checked_in_at: '2026-12-01T15:30:00Z' };
const ISSUED_PASS: OverflowPass = overflowPassFixture as OverflowPass;
const attendant = (over: Record<string, unknown> = {}) => ({
  id: '0191a2b3-0000-7000-8000-0000000000b1',
  email: 'rosa@example.com',
  first_name: 'Rosa',
  last_name: 'Díaz',
  status: 'active',
  created_at: '2026-11-30T12:00:00Z',
  ...over,
});

const page = (items: unknown[]) => jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 25, next_cursor: null } } });
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const callsTo = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

type Route = Response | (() => Response);
type State = { place: OverflowPlace; passes: OverflowPass[]; attendants: unknown[] };
function stubApi(state: State, routes: Record<string, Route> = {}) {
  return stubFetch(async (url, init) => {
    const target = new URL(url, 'http://x');
    const key = `${init.method ?? 'GET'} ${target.pathname}`;
    const found = routes[key];
    if (found !== undefined) return typeof found === 'function' ? found() : found.clone();
    if (key === `GET ${PLACES}`) {
      const retired = target.searchParams.get('state') === 'retired';
      return page((state.place.retired_at !== null) === retired ? [state.place] : []);
    }
    if (key === `GET ${PLACES}/${state.place.id}/passes`) {
      const status = target.searchParams.get('status');
      return page(state.passes.filter((pass) => status === null || pass.status === status));
    }
    if (key === `GET ${PLACES}/${state.place.id}/attendants`) return jsonResponse(200, successBody(state.attendants));
    return jsonResponse(500, errorBody('internal.unexpected'));
  });
}

const dialogOf = async (name: string) => within(await screen.findByRole('dialog', { name }));
const fillReason = (dialog: ReturnType<typeof within>, value = 'Motivo de prueba') => fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value } });

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PlaceDetail', () => {
  test('place detail voids an inside pass with a reason and refreshes the counts', async () => {
    const live = { ...PLAZA, inside: 1, issued_today: 2 };
    const state: State = { place: live, passes: [ISSUED_PASS, INSIDE_PASS], attendants: [] };
    const fetchMock = stubApi(state, {
      [`POST /api/admin/v1/overflow-passes/${INSIDE_PASS.id}/void`]: () => {
        state.passes = [ISSUED_PASS, { ...INSIDE_PASS, status: 'void', voided_at: '2026-12-01T16:00:00Z' }];
        state.place = { ...live, inside: 0, issued_today: 1 };
        return jsonResponse(200, successBody(state.passes[1]));
      },
    });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Parqueo Plaza Colonial' })).toBeInTheDocument();
    expect(await screen.findByText('Adentro 1 · Emitidos hoy 2 de 60')).toBeInTheDocument();

    const row = await screen.findByRole('row', { name: /B654321/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Acciones para B654321' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Anular pase' }));
    const dialog = await dialogOf('Anular pase');
    expect(dialog.getByText('El pase deja de servir para entrar.')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Anular pase' }));
    expect(await dialog.findByText(/al menos 3/i)).toBeInTheDocument();
    fillReason(dialog, 'Vehículo equivocado');
    fireEvent.click(dialog.getByRole('button', { name: 'Anular pase' }));

    await waitFor(() => expect(callsTo(fetchMock, `POST /api/admin/v1/overflow-passes/${INSIDE_PASS.id}/void`)).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, `POST /api/admin/v1/overflow-passes/${INSIDE_PASS.id}/void`)[0]!)).toEqual({ reason: 'Vehículo equivocado' });
    expect(await screen.findByText('Adentro 0 · Emitidos hoy 1 de 60')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a pass in another status offers no void; the status filter asks the server', async () => {
    const state: State = { place: PLAZA, passes: [{ ...ISSUED_PASS, status: 'exited' }, INSIDE_PASS], attendants: [] };
    const fetchMock = stubApi(state);
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);
    const exited = await screen.findByRole('row', { name: /A123456/ });
    expect(within(exited).queryByRole('button', { name: /Acciones/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Estado del pase'), { target: { value: 'inside' } });
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => new URL(String(call[0]), 'http://x').searchParams.get('status') === 'inside')).toBe(true));
  });

  test('invite attendant posts the form; a reissue shows "Se envió un código nuevo"', async () => {
    const state: State = { place: PLAZA, passes: [], attendants: [] };
    const route = `POST ${PLACES}/${PLAZA.id}/attendants`;
    const fetchMock = stubApi(state, { [route]: jsonResponse(201, successBody(attendant({ status: 'pending_verification' }))) });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Invitar encargado' }));
    const dialog = await dialogOf('Invitar encargado');
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar invitación' }));
    expect(await dialog.findAllByText(/./, { selector: '[id$="-error"]' })).not.toHaveLength(0);
    fireEvent.change(dialog.getByLabelText('Correo'), { target: { value: 'rosa@example.com' } });
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Rosa' } });
    fireEvent.change(dialog.getByLabelText('Apellidos'), { target: { value: 'Díaz' } });
    fillReason(dialog, 'Turno de la tarde');
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar invitación' }));

    await waitFor(() => expect(callsTo(fetchMock, route)).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, route)[0]!)).toEqual({
      email: 'rosa@example.com',
      first_name: 'Rosa',
      last_name: 'Díaz',
      locale: 'es-DO',
      reason: 'Turno de la tarde',
    });
    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    // The code goes by email: nothing in the page shows one.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a reissued invitation answers 200 and says a new code was sent', async () => {
    const state: State = { place: PLAZA, passes: [], attendants: [attendant({ status: 'pending_verification' })] };
    stubApi(state, { [`POST ${PLACES}/${PLAZA.id}/attendants`]: jsonResponse(200, successBody(attendant({ status: 'pending_verification' }))) });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Invitar encargado' }));
    const dialog = await dialogOf('Invitar encargado');
    fireEvent.change(dialog.getByLabelText('Correo'), { target: { value: 'rosa@example.com' } });
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Rosa' } });
    fireEvent.change(dialog.getByLabelText('Apellidos'), { target: { value: 'Díaz' } });
    fillReason(dialog);
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar invitación' }));
    expect(await screen.findByText('Se envió un código nuevo')).toBeInTheDocument();
  });

  test('a taken email stays in the dialog with the mapped message', async () => {
    const state: State = { place: PLAZA, passes: [], attendants: [] };
    stubApi(state, { [`POST ${PLACES}/${PLAZA.id}/attendants`]: jsonResponse(409, errorBody('user.email_taken')) });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Invitar encargado' }));
    const dialog = await dialogOf('Invitar encargado');
    fireEvent.change(dialog.getByLabelText('Correo'), { target: { value: 'rosa@example.com' } });
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Rosa' } });
    fireEvent.change(dialog.getByLabelText('Apellidos'), { target: { value: 'Díaz' } });
    fillReason(dialog);
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar invitación' }));
    expect(await dialog.findByText('No pudimos completar el registro con ese correo.')).toBeInTheDocument();
  });

  test('revoke access asks a reason and shows Suspendido', async () => {
    const state: State = { place: PLAZA, passes: [], attendants: [attendant()] };
    const route = '/api/admin/v1/attendants/0191a2b3-0000-7000-8000-0000000000b1/revoke';
    const fetchMock = stubApi(state, {
      [`POST ${route}`]: () => {
        state.attendants = [attendant({ status: 'suspended' })];
        return jsonResponse(200, successBody(state.attendants[0]));
      },
    });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);

    const item = (await screen.findByText('Rosa Díaz')).closest('li')!;
    expect(within(item).getByText('Activo')).toBeInTheDocument();
    fireEvent.click(within(item).getByRole('button', { name: /Revocar acceso/ }));
    const dialog = await dialogOf('Revocar acceso');
    expect(dialog.getByText('La persona no podrá registrar entradas ni salidas.')).toBeInTheDocument();
    fillReason(dialog, 'Dejó el turno');
    fireEvent.click(dialog.getByRole('button', { name: 'Revocar acceso' }));

    await waitFor(() => expect(callsTo(fetchMock, `POST ${route}`)).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, `POST ${route}`)[0]!)).toEqual({ reason: 'Dejó el turno' });
    expect(await within(screen.getByText('Rosa Díaz').closest('li')!).findByText('Suspendido')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revocar acceso/ })).not.toBeInTheDocument();
  });

  test('shows the attendant check-in link with a copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    stubApi({ place: PLAZA, passes: [], attendants: [] });
    renderWithProviders(<PlaceDetail id={PLAZA.id} />);
    expect(await screen.findByText('/es-DO/attendant/login')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar enlace' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/es-DO/attendant/login`));
  });

  test('a retired place is read-only: no invite, passes visible and voidable', async () => {
    const state: State = { place: ATARAZANA, passes: [INSIDE_PASS], attendants: [attendant({ status: 'suspended' })] };
    stubApi(state);
    renderWithProviders(<PlaceDetail id={ATARAZANA.id} />);
    expect(await screen.findByText('Este lugar está retirado. Solo puedes ver sus pases y anularlos.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invitar encargado' })).not.toBeInTheDocument();
    const row = await screen.findByRole('row', { name: /B654321/ });
    expect(within(row).getByRole('button', { name: 'Acciones para B654321' })).toBeInTheDocument();
  });

  test('an inactive place cannot take new attendants', async () => {
    stubApi({ place: overflowPlacesFixture[1]!, passes: [], attendants: [] });
    renderWithProviders(<PlaceDetail id={overflowPlacesFixture[1]!.id} />);
    expect(await screen.findByText('Este lugar está inactivo. Actívalo para invitar encargados.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invitar encargado' })).not.toBeInTheDocument();
  });

  test('an unknown place says so', async () => {
    stubApi({ place: PLAZA, passes: [], attendants: [] });
    renderWithProviders(<PlaceDetail id="0191a2b3-0f10-7000-8000-0000000000ff" />);
    expect(await screen.findByText('No encontramos ese lugar alterno.')).toBeInTheDocument();
  });
});
