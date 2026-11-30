import { deskTicketResultFixture, errorBody, overflowPassResultFixture, overflowPlacesFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import QRCode from 'qrcode';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { DeskPage } from './DeskPage';

const [PLAZA, CONDE] = overflowPlacesFixture;
const PLACES = [
  { ...PLAZA!, inside: 3, issued_today: 12 },
  { ...CONDE!, active: true, capacity: 25, inside: 25, issued_today: 25 },
  { ...overflowPlacesFixture[2]!, active: false },
];
const page = (items: unknown[]) => jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 100, next_cursor: null } } });
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const callsTo = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);

const TICKETS = 'POST /api/admin/v1/desk/tickets';
const PASSES = 'POST /api/admin/v1/desk/overflow-passes';
type Route = Response | (() => Response);
function stubApi(routes: Record<string, Route> = {}) {
  return stubFetch(async (url, init) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    const found = routes[key];
    if (found !== undefined) return typeof found === 'function' ? found() : found.clone();
    if (key === 'GET /api/admin/v1/overflow-places') return page(PLACES);
    if (key === 'GET /api/admin/v1/desk/history') return page([]);
    return jsonResponse(500, errorBody('internal.unexpected'));
  });
}

const admit = () => within(screen.getByRole('region', { name: 'Admitir aquí' }));
const send = () => within(screen.getByRole('region', { name: 'Enviar a un lugar alterno' }));
type Scope = ReturnType<typeof within>;
const fill = (scope: Scope, label: string, value: string) => fireEvent.change(scope.getByLabelText(label), { target: { value } });

let printSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  printSpy = vi.fn();
  vi.stubGlobal('print', printSpy);
  window.print = printSpy as unknown as typeof window.print;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Admitir aquí', () => {
  test('by email posts plate, email, delivery email, locale and reason; shows the grouped code once', async () => {
    const fetchMock = stubApi({ [TICKETS]: jsonResponse(201, successBody(deskTicketResultFixture)) });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Correo', 'driver@example.com');
    fill(admit(), 'Motivo', 'El conductor no tiene la app');
    fireEvent.click(admit().getByRole('button', { name: 'Emitir ticket' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Ticket emitido' }));
    expect(dialog.getByText('ABCD-EFGH-JKMN-PQRS')).toBeInTheDocument();
    expect(sentBody(fetchMock, callsTo(fetchMock, TICKETS).length ? fetchMock.mock.calls.findIndex((c) => keyOf(c) === TICKETS) : 0)).toEqual({
      plate: 'A123456',
      email: 'driver@example.com',
      delivery: 'email',
      locale: 'es-DO',
      reason: 'El conductor no tiene la app',
    });
  });

  test('choosing Imprimir hides the email field, never sends an email and prints the ticket view', async () => {
    const fetchMock = stubApi({ [TICKETS]: jsonResponse(201, successBody(deskTicketResultFixture)) });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Correo', 'stale@example.com');
    fireEvent.click(admit().getByRole('radio', { name: 'Imprimir' }));
    expect(admit().queryByLabelText('Correo')).not.toBeInTheDocument();
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Motivo', 'Sin correo a la mano');
    fireEvent.click(admit().getByRole('button', { name: 'Emitir ticket' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Ticket emitido' }));
    const body = sentBody(fetchMock, fetchMock.mock.calls.findIndex((c) => keyOf(c) === TICKETS));
    expect(body).toMatchObject({ delivery: 'print' });
    expect(body).not.toHaveProperty('email');

    expect(document.querySelector('.print-only')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Imprimir' }));
    const view = document.querySelector('.print-only') as HTMLElement;
    expect(view).not.toBeNull();
    expect(within(view).getByText('ABCD-EFGH-JKMN-PQRS')).toBeInTheDocument();
    expect(within(view).getByText('Paga en la estación de pago antes de salir')).toBeInTheDocument();
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  test('closing the result dialog drops the code (not in the DOM, not in storage or the URL)', async () => {
    stubApi({ [TICKETS]: jsonResponse(201, successBody(deskTicketResultFixture)) });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Correo', 'driver@example.com');
    fill(admit(), 'Motivo', 'El conductor no tiene la app');
    fireEvent.click(admit().getByRole('button', { name: 'Emitir ticket' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Ticket emitido' }));
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage }) + window.location.href).not.toMatch(/ABCDEFGH/);
    fireEvent.click(dialog.getByRole('button', { name: 'Listo' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.textContent).not.toContain('ABCD');
    expect(document.body.textContent).not.toContain('EFGH');
    expect(admit().getByLabelText('Placa')).toHaveValue('');
  });

  test('a double submit while in flight posts once', async () => {
    let release: (value: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => (release = resolve));
    const fetchMock = stubApi();
    fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
      const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
      if (key === TICKETS) return gate;
      return page(PLACES);
    });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Correo', 'driver@example.com');
    fill(admit(), 'Motivo', 'El conductor no tiene la app');
    const submit = admit().getByRole('button', { name: 'Emitir ticket' });
    fireEvent.click(submit);
    await waitFor(() => expect(callsTo(fetchMock, TICKETS)).toHaveLength(1));
    fireEvent.click(admit().getByRole('button', { name: 'Emitiendo…' }));
    fireEvent.submit(submit.closest('form')!);
    release(jsonResponse(201, successBody(deskTicketResultFixture)));
    await screen.findByRole('dialog', { name: 'Ticket emitido' });
    expect(callsTo(fetchMock, TICKETS)).toHaveLength(1);
  });

  test('two synchronous submits post once', async () => {
    const fetchMock = stubApi({ [TICKETS]: jsonResponse(201, successBody(deskTicketResultFixture)) });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Correo', 'driver@example.com');
    fill(admit(), 'Motivo', 'El conductor no tiene la app');
    const form = admit().getByRole('button', { name: 'Emitir ticket' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByRole('dialog', { name: 'Ticket emitido' });
    expect(callsTo(fetchMock, TICKETS)).toHaveLength(1);
  });

  test('lot_full offers Enviar a un lugar alterno with the plate prefilled', async () => {
    stubApi({ [TICKETS]: jsonResponse(409, errorBody('gate.lot_full')) });
    renderWithProviders(<DeskPage />);
    fill(admit(), 'Placa', 'A123456');
    fill(admit(), 'Correo', 'driver@example.com');
    fill(admit(), 'Motivo', 'El conductor no tiene la app');
    fireEvent.click(admit().getByRole('button', { name: 'Emitir ticket' }));

    expect(await admit().findByText('El parqueo está lleno. Envía al conductor a un lugar alterno.')).toBeInTheDocument();
    fireEvent.click(admit().getByRole('button', { name: 'Enviar a un lugar alterno' }));
    expect(send().getByLabelText('Placa')).toHaveValue('A123456');
    expect(admit().queryByText('El parqueo está lleno. Envía al conductor a un lugar alterno.')).not.toBeInTheDocument();
  });
});

describe('Enviar a un lugar alterno', () => {
  test('lists active places with counts and disables a full one', async () => {
    stubApi();
    renderWithProviders(<DeskPage />);
    const select = await send().findByLabelText('Lugar');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    const options = within(select).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Elige un lugar', 'Parqueo Plaza Colonial · 12 de 60 ocupados', 'Lote Calle El Conde · 25 de 25 ocupados · Lleno']);
    expect(options[2]).toBeDisabled();
    expect(options[1]).toBeEnabled();
  });

  test('issues a pass: posts place, plate and reason, then renders the QR for MPPASS and the place', async () => {
    const toDataURL = vi.spyOn(QRCode, 'toDataURL').mockResolvedValue('data:image/png;base64,AAAA' as never);
    const fetchMock = stubApi({ [PASSES]: jsonResponse(201, successBody(overflowPassResultFixture)) });
    renderWithProviders(<DeskPage />, { locale: 'en' });
    const scope = within(screen.getByRole('region', { name: 'Send to an alternate place' }));
    const select = await scope.findByLabelText('Place');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: PLAZA!.id } });
    fireEvent.change(scope.getByLabelText('Plate'), { target: { value: 'A123456' } });
    fireEvent.click(scope.getByRole('radio', { name: 'Print' }));
    fireEvent.change(scope.getByLabelText('Reason'), { target: { value: 'Lot is full today' } });
    fireEvent.click(scope.getByRole('button', { name: 'Issue pass' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Pass issued' }));
    expect(sentBody(fetchMock, fetchMock.mock.calls.findIndex((c) => keyOf(c) === PASSES))).toEqual({
      place_id: PLAZA!.id,
      plate: 'A123456',
      delivery: 'print',
      locale: 'en',
      reason: 'Lot is full today',
    });
    expect(dialog.getByText('ABCD-EFGH-JKMN-PQRS')).toBeInTheDocument();
    expect(dialog.getByText(/Parqueo Plaza Colonial/)).toBeInTheDocument();
    expect(dialog.getByText(/Calle Hostos 120/)).toBeInTheDocument();
    expect(toDataURL).toHaveBeenCalledWith('MPPASS:ABCDEFGHJKMNPQRS', expect.anything());
    expect(await dialog.findByRole('img', { name: 'Pass QR code' })).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    expect(JSON.stringify(toDataURL.mock.calls)).not.toMatch(/ABCD-/);
  });

  test('place_full names the capacity', async () => {
    stubApi({ [PASSES]: jsonResponse(409, errorBody('overflow_pass.place_full', { capacity: 60 })) });
    renderWithProviders(<DeskPage />);
    const select = await send().findByLabelText('Lugar');
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: PLAZA!.id } });
    fill(send(), 'Placa', 'A123456');
    fireEvent.click(send().getByRole('radio', { name: 'Imprimir' }));
    fill(send(), 'Motivo', 'El parqueo está lleno hoy');
    fireEvent.click(send().getByRole('button', { name: 'Emitir pase' }));
    expect(await send().findByText('Ese lugar alterno está lleno (60 espacios).')).toBeInTheDocument();
  });
});
