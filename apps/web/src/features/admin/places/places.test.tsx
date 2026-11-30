import type { OverflowPlace } from '@mypark/contracts';
import { errorBody, overflowPlacesFixture, successBody, validationBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { PlacesPage } from './PlacesPage';

const BASE = '/api/admin/v1/overflow-places';
const [PLAZA, CONDE, ATARAZANA] = overflowPlacesFixture as [OverflowPlace, OverflowPlace, OverflowPlace];

const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const calls = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;
const listUrls = (mock: ReturnType<typeof stubFetch>) => calls(mock, `GET ${BASE}`).map((call) => new URL(String(call[0]), 'http://x'));

type Route = Response | (() => Response);
/** Serves the list the way the server does: live places unless `state=retired`. */
function stubApi(routes: Record<string, Route> = {}, rows: OverflowPlace[] = overflowPlacesFixture) {
  return stubFetch(async (url, init) => {
    const target = new URL(url, 'http://x');
    const found = routes[`${init.method ?? 'GET'} ${target.pathname}`];
    if (found !== undefined) return typeof found === 'function' ? found() : found.clone();
    if ((init.method ?? 'GET') === 'GET' && target.pathname === BASE) {
      const retired = target.searchParams.get('state') === 'retired';
      const items = rows.filter((row) => (row.retired_at !== null) === retired);
      return jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 25, next_cursor: null } } });
    }
    return jsonResponse(500, errorBody('internal.unexpected'));
  });
}

const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}\\b`) });
/** Opens "Acciones para {name}" and clicks the item. */
function chooseAction(name: string, item: string) {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: `Acciones para ${name}` }));
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: item }));
}
const fillReason = (dialog: ReturnType<typeof within>) => fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: 'Cambio de convenio' } });
const type = (dialog: ReturnType<typeof within>, label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });

async function newDialog() {
  fireEvent.click(await screen.findByRole('button', { name: 'Nuevo lugar' }));
  return within(await screen.findByRole('dialog', { name: 'Nuevo lugar alterno' }));
}
async function editDialog(name: string) {
  await screen.findByText(name);
  chooseAction(name, `Editar ${name}`);
  return within(await screen.findByRole('dialog', { name: `Editar ${name}` }));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PlacesPage', () => {
  test('places list shows Adentro and Emitidos hoy and links to the detail', async () => {
    stubApi({}, overflowPlacesFixture.map((row, index) => (index === 0 ? { ...row, inside: 4, issued_today: 9 } : row)));
    renderWithProviders(<PlacesPage />);

    await screen.findByText('Parqueo Plaza Colonial');
    const plaza = within(rowOf('Parqueo Plaza Colonial'));
    expect(screen.getByRole('columnheader', { name: 'Adentro' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Emitidos hoy' })).toBeInTheDocument();
    expect(plaza.getByText('4')).toBeInTheDocument();
    expect(plaza.getByText('9')).toBeInTheDocument();
    expect(plaza.getByRole('link', { name: 'Parqueo Plaza Colonial' })).toHaveAttribute('href', `/es-DO/admin/settings/places/${PLAZA.id}`);
  });

  test('lists live places with an Abrir en mapas link that opens safely', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<PlacesPage />);

    expect(await screen.findByText('Parqueo Plaza Colonial')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Lugares alternos' })).toBeInTheDocument();
    expect(listUrls(fetchMock)[0]!.searchParams.get('state')).toBe('live');
    // The retired place is on the other tab.
    expect(screen.queryByText('Estacionamiento Atarazana')).not.toBeInTheDocument();

    const plaza = within(rowOf('Parqueo Plaza Colonial'));
    expect(plaza.getByText('Activo')).toBeInTheDocument();
    expect(plaza.getByText('60')).toBeInTheDocument();
    expect(within(rowOf('Lote Calle El Conde')).getByText('Inactivo')).toBeInTheDocument();

    // The link is the server's `map_url`: for the place without a pasted link it is the built one.
    const link = plaza.getByRole('link', { name: /Abrir en mapas/ });
    expect(link).toHaveAttribute('href', PLAZA.map_url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(rowOf('Lote Calle El Conde')).getByRole('link', { name: /Abrir en mapas/ })).toHaveAttribute('href', CONDE.map_url);
  });

  test('retired tab lists retired places without actions', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<PlacesPage />);
    await screen.findByText('Parqueo Plaza Colonial');

    fireEvent.click(screen.getByRole('tab', { name: 'Retirados' }));
    expect(await screen.findByText('Estacionamiento Atarazana')).toBeInTheDocument();
    expect(screen.queryByText('Parqueo Plaza Colonial')).not.toBeInTheDocument();
    expect(listUrls(fetchMock).at(-1)!.searchParams.get('state')).toBe('retired');

    const row = within(rowOf('Estacionamiento Atarazana'));
    expect(row.getByText('Retirado')).toBeInTheDocument();
    expect(row.queryByRole('button')).not.toBeInTheDocument();
    expect(row.getByRole('link', { name: /Abrir en mapas/ })).toHaveAttribute('href', ATARAZANA.map_url);

    fireEvent.click(screen.getByRole('tab', { name: 'Activos' }));
    expect(await screen.findByText('Parqueo Plaza Colonial')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Activos' })).toHaveAttribute('aria-selected', 'true');
  });

  test('the tabs move with the arrow keys', async () => {
    stubApi();
    renderWithProviders(<PlacesPage />);
    await screen.findByText('Parqueo Plaza Colonial');

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Retirados' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Retirados' })).toHaveFocus();
  });

  describe('create', () => {
    const fillRequired = (dialog: ReturnType<typeof within>) => {
      type(dialog, 'Nombre', '  Parqueo Nuevo ');
      type(dialog, 'Dirección', 'Calle Duarte 5');
      type(dialog, 'Capacidad', '30');
      fillReason(dialog);
    };

    test('sends only what was filled, the link trimmed and the coordinates as numbers', async () => {
      const fetchMock = stubApi({ [`POST ${BASE}`]: jsonResponse(201, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      type(dialog, 'Enlace de Google Maps', ' https://maps.app.goo.gl/abc ');
      type(dialog, 'Latitud', '18.47');
      type(dialog, 'Longitud', '-69.88');
      const reads = listUrls(fetchMock).length;
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await waitFor(() => expect(calls(fetchMock, `POST ${BASE}`)).toHaveLength(1));
      expect(bodyOf(calls(fetchMock, `POST ${BASE}`)[0]!)).toEqual({
        name: 'Parqueo Nuevo',
        address: 'Calle Duarte 5',
        maps_url: 'https://maps.app.goo.gl/abc',
        latitude: 18.47,
        longitude: -69.88,
        capacity: 30,
        active: true,
        reason: 'Cambio de convenio',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(listUrls(fetchMock).length).toBeGreaterThan(reads));
    });

    test('leaves the optional fields out when they are empty', async () => {
      const fetchMock = stubApi({ [`POST ${BASE}`]: jsonResponse(201, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      fireEvent.click(dialog.getByLabelText(/^Activo/));
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await waitFor(() => expect(calls(fetchMock, `POST ${BASE}`)).toHaveLength(1));
      expect(bodyOf(calls(fetchMock, `POST ${BASE}`)[0]!)).toEqual({
        name: 'Parqueo Nuevo',
        address: 'Calle Duarte 5',
        capacity: 30,
        active: false,
        reason: 'Cambio de convenio',
      });
    });

    test.each([
      ['an http link', 'http://maps.app.goo.gl/abc'],
      ['a foreign host', 'https://evil.example/maps'],
      ['a google redirect path', 'https://www.google.com/url?q=https://evil.example'],
      ['a shortlink that is not for maps', 'https://goo.gl/abc'],
      ['an empty path segment', 'https://www.google.com//maps'],
      ['a javascript link', 'javascript:alert(1)'],
    ])('the form refuses %s before sending', async (_label, link) => {
      const fetchMock = stubApi({ [`POST ${BASE}`]: jsonResponse(201, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      type(dialog, 'Enlace de Google Maps', link);
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await waitFor(() => expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveAttribute('aria-invalid', 'true'));
      expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveAccessibleDescription(/Pega un enlace https de Google Maps/);
      expect(calls(fetchMock, `POST ${BASE}`)).toHaveLength(0);
    });

    test('refuses a control character in the name, a half pair of coordinates and out-of-range numbers', async () => {
      const fetchMock = stubApi({ [`POST ${BASE}`]: jsonResponse(201, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      type(dialog, 'Nombre', 'Parqueo\u202eNuevo');
      type(dialog, 'Latitud', '95');
      type(dialog, 'Capacidad', '0');
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await waitFor(() => expect(dialog.getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true'));
      expect(dialog.getByLabelText('Latitud')).toHaveAccessibleDescription('La latitud va de -90 a 90.');
      expect(dialog.getByLabelText('Longitud')).toHaveAttribute('aria-invalid', 'true');
      expect(dialog.getByLabelText('Capacidad')).toHaveAccessibleDescription(/La capacidad va de 1 a 10000./);
      expect(calls(fetchMock, `POST ${BASE}`)).toHaveLength(0);
    });

    test('a 409 name_taken shows on the name field', async () => {
      stubApi({ [`POST ${BASE}`]: jsonResponse(409, errorBody('overflow_place.name_taken')) });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await dialog.findByText('Ya hay un lugar alterno con ese nombre.');
      expect(dialog.getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true');
      expect(dialog.getByLabelText('Nombre')).toHaveAccessibleDescription(/Ya hay un lugar alterno/);
    });

    test('server field errors land on their fields: the map link, the name and the range of a number', async () => {
      stubApi({
        [`POST ${BASE}`]: jsonResponse(
          422,
          validationBody([
            { field: 'maps_url', rule: 'map_url' },
            { field: 'name', rule: 'pattern' },
            { field: 'latitude', rule: 'max', param: '90' },
          ]),
        ),
      });
      renderWithProviders(<PlacesPage />);
      const dialog = await newDialog();
      fillRequired(dialog);
      type(dialog, 'Enlace de Google Maps', 'https://maps.app.goo.gl/abc');
      fireEvent.click(dialog.getByRole('button', { name: 'Crear lugar' }));

      await waitFor(() => expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveAttribute('aria-invalid', 'true'));
      expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveAccessibleDescription(/Pega un enlace https de Google Maps/);
      expect(dialog.getByLabelText('Nombre')).toHaveAccessibleDescription('El formato no es válido.');
      expect(dialog.getByLabelText('Latitud')).toHaveAccessibleDescription('La latitud va de -90 a 90.');
    });
  });

  describe('edit', () => {
    test('prefills the pasted link, sends every field and keeps the link when it is not touched', async () => {
      const fetchMock = stubApi({ [`PATCH ${BASE}/${PLAZA.id}`]: jsonResponse(200, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await editDialog('Parqueo Plaza Colonial');

      expect(dialog.getByLabelText('Nombre')).toHaveValue('Parqueo Plaza Colonial');
      expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveValue('https://maps.app.goo.gl/abc123');
      expect(dialog.getByLabelText('Latitud')).toHaveValue('18.4745');
      expect(dialog.getByLabelText('Capacidad')).toHaveValue('60');
      type(dialog, 'Capacidad', '75');
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(calls(fetchMock, `PATCH ${BASE}/${PLAZA.id}`)).toHaveLength(1));
      expect(bodyOf(calls(fetchMock, `PATCH ${BASE}/${PLAZA.id}`)[0]!)).toEqual({
        name: 'Parqueo Plaza Colonial',
        address: PLAZA.address,
        maps_url: 'https://maps.app.goo.gl/abc123',
        latitude: 18.4745,
        longitude: -69.8832,
        capacity: 75,
        active: true,
        reason: 'Cambio de convenio',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    test('emptying the link says it will be removed and leaves maps_url out of the body', async () => {
      const fetchMock = stubApi({ [`PATCH ${BASE}/${PLAZA.id}`]: jsonResponse(200, successBody(PLAZA)) });
      renderWithProviders(<PlacesPage />);
      const dialog = await editDialog('Parqueo Plaza Colonial');
      const field = dialog.getByLabelText('Enlace de Google Maps');
      expect(field).toHaveAccessibleDescription(/Opcional/);

      type(dialog, 'Enlace de Google Maps', '');
      expect(field).toHaveAccessibleDescription('El enlace guardado se quitará al guardar. Escribe uno para conservarlo.');
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(calls(fetchMock, `PATCH ${BASE}/${PLAZA.id}`)).toHaveLength(1));
      const body = bodyOf(calls(fetchMock, `PATCH ${BASE}/${PLAZA.id}`)[0]!);
      expect(body).not.toHaveProperty('maps_url');
      expect(body).toMatchObject({ name: 'Parqueo Plaza Colonial', capacity: 60, latitude: 18.4745, longitude: -69.8832, active: true });
    });

    test('a place without a link shows the plain hint, and emptying both coordinates clears them', async () => {
      const fetchMock = stubApi({ [`PATCH ${BASE}/${ATARAZANA.id}`]: jsonResponse(200, successBody(ATARAZANA)) }, [
        { ...ATARAZANA, retired_at: null },
      ]);
      renderWithProviders(<PlacesPage />);
      const dialog = await editDialog('Estacionamiento Atarazana');
      expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveAccessibleDescription(/Opcional/);
      expect(dialog.getByLabelText('Enlace de Google Maps')).toHaveValue('');

      type(dialog, 'Latitud', '');
      type(dialog, 'Longitud', '');
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await waitFor(() => expect(calls(fetchMock, `PATCH ${BASE}/${ATARAZANA.id}`)).toHaveLength(1));
      const body = bodyOf(calls(fetchMock, `PATCH ${BASE}/${ATARAZANA.id}`)[0]!);
      expect(body).not.toHaveProperty('latitude');
      expect(body).not.toHaveProperty('longitude');
      expect(body).not.toHaveProperty('maps_url');
    });

    test('a 409 name_taken shows on the name field', async () => {
      stubApi({ [`PATCH ${BASE}/${PLAZA.id}`]: jsonResponse(409, errorBody('overflow_place.name_taken')) });
      renderWithProviders(<PlacesPage />);
      const dialog = await editDialog('Parqueo Plaza Colonial');
      type(dialog, 'Nombre', 'Lote Calle El Conde');
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await dialog.findByText('Ya hay un lugar alterno con ese nombre.');
      expect(dialog.getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true');
    });

    test('a place retired meanwhile answers in a banner and reads the list again', async () => {
      const fetchMock = stubApi({ [`PATCH ${BASE}/${PLAZA.id}`]: jsonResponse(409, errorBody('overflow_place.retired')) });
      renderWithProviders(<PlacesPage />);
      const dialog = await editDialog('Parqueo Plaza Colonial');
      const reads = listUrls(fetchMock).length;
      fillReason(dialog);
      fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));

      await dialog.findByText('Ese lugar alterno está retirado.');
      await waitFor(() => expect(listUrls(fetchMock).length).toBeGreaterThan(reads));
    });
  });

  describe('retire', () => {
    const retire = async (name: string) => {
      await screen.findByText(name);
      chooseAction(name, `Retirar ${name}`);
      const dialog = within(await screen.findByRole('dialog', { name: `Retirar ${name}` }));
      fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: 'Cerró el convenio' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Retirar' }));
      return dialog;
    };

    test('posts the reason, closes the dialog, reads the list again and moves focus to the heading', async () => {
      const fetchMock = stubApi({ [`POST ${BASE}/${CONDE.id}/retire`]: jsonResponse(200, successBody({ ...CONDE, retired_at: '2026-11-28T12:00:00Z' })) });
      renderWithProviders(<PlacesPage />);
      await screen.findByText('Lote Calle El Conde');
      const reads = listUrls(fetchMock).length;
      await retire('Lote Calle El Conde');

      await waitFor(() => expect(calls(fetchMock, `POST ${BASE}/${CONDE.id}/retire`)).toHaveLength(1));
      expect(bodyOf(calls(fetchMock, `POST ${BASE}/${CONDE.id}/retire`)[0]!)).toEqual({ reason: 'Cerró el convenio' });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Lugares alternos' })).toHaveFocus());
      await waitFor(() => expect(listUrls(fetchMock).length).toBeGreaterThan(reads));
    });

    test('a 409 retired and a 404 answer in the dialog and keep it open', async () => {
      let answer: Response = jsonResponse(409, errorBody('overflow_place.retired'));
      stubApi({ [`POST ${BASE}/${CONDE.id}/retire`]: () => answer.clone() });
      renderWithProviders(<PlacesPage />);
      const dialog = await retire('Lote Calle El Conde');
      await dialog.findByText('Ese lugar alterno está retirado.');

      answer = jsonResponse(404, errorBody('overflow_place.not_found'));
      fireEvent.click(dialog.getByRole('button', { name: 'Retirar' }));
      expect(await dialog.findByText('No encontramos ese lugar alterno.')).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });
});

