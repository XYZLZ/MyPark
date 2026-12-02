import { attendantMeFixture, errorBody, passScanOkFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { CheckInScreen } from './CheckInScreen';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

const me = attendantMeFixture;
const meAfter = { ...me, place: { ...me.place, inside: me.place.inside + 1 } };
const done = { ...passScanOkFixture.pass, status: 'inside' };
const CODE = 'ABCD-EFGH-JKMN-PQRS';

const scan = (body: unknown) => jsonResponse(200, successBody(body));

function typeCode(value = CODE) {
  fireEvent.change(screen.getByLabelText('Código del pase'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar pase' }));
}

describe('CheckInScreen', () => {
  test('shows the place, inside and capacity', () => {
    renderWithProviders(<CheckInScreen me={me} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Parqueo Plaza Colonial · Adentro: 3 de 20');
    expect(screen.getByRole('heading', { name: 'Escribir el código' })).toBeInTheDocument();
  });

  test('manual code posts scan and shows plate and Registrar entrada, focused', async () => {
    const fetchMock = stubFetch(scan(passScanOkFixture));
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();

    const action = await screen.findByRole('button', { name: 'Registrar entrada' });
    expect(screen.getByText('A123456')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/attendant/v1/passes/scan');
    expect(sentBody(fetchMock)).toEqual({ code: CODE });
    await waitFor(() => expect(action).toHaveFocus());
  });

  test('Registrar entrada calls check-in, announces the result and refreshes the count', async () => {
    const fetchMock = stubFetch(
      scan(passScanOkFixture),
      jsonResponse(200, successBody(done)),
      jsonResponse(200, successBody(meAfter)),
    );
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Entrada registrada: A123456'));
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/attendant/v1/passes/${passScanOkFixture.pass.id}/check-in`);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Adentro: 4 de 20');
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).not.toBeInTheDocument();
  });

  test('Registrar salida calls check-out for an inside pass', async () => {
    const fetchMock = stubFetch(
      scan({ ...passScanOkFixture, pass: done, next_action: 'check_out' }),
      jsonResponse(200, successBody({ ...done, status: 'exited' })),
      jsonResponse(200, successBody(me)),
    );
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar salida' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Salida registrada: A123456'));
    expect(fetchMock.mock.calls[1]![0]).toMatch(/\/check-out$/);
  });

  test.each([
    ['unknown', null, 'Ese código no es un pase de MyPark.'],
    ['wrong_place', null, 'Este pase es de otro lugar alterno.'],
    ['void', { ...done, status: 'void' }, 'Este pase fue anulado.'],
    ['exited', { ...done, status: 'exited' }, 'Este pase ya registró su salida.'],
    ['expired', { ...passScanOkFixture.pass }, 'Este pase venció a medianoche.'],
  ])('the %s outcome shows its message and no action', async (outcome, pass, message) => {
    stubFetch(scan({ outcome, pass, next_action: null }));
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument();
  });

  test('a 409 on check-in shows the current status and drops the action', async () => {
    stubFetch(
      scan(passScanOkFixture),
      jsonResponse(409, { ...errorBody('overflow_pass.invalid_state'), error: { code: 'overflow_pass.invalid_state', message: 'x', details: { status: 'inside' } } }),
      jsonResponse(200, successBody(me)),
    );
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Adentro'));
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).not.toBeInTheDocument();
  });

  test('a double click on the action sends one check-in', async () => {
    const fetchMock = stubFetch(scan(passScanOkFixture), jsonResponse(200, successBody(done)), jsonResponse(200, successBody(meAfter)));
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    const action = await screen.findByRole('button', { name: 'Registrar entrada' });
    fireEvent.click(action);
    fireEvent.click(action);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Entrada registrada'));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/check-in'))).toHaveLength(1);
  });

  test('a failed scan keeps the typed code and focuses the alert; a refusal clears it and focuses the input', async () => {
    stubFetch(jsonResponse(500, errorBody('internal.unexpected')), scan({ outcome: 'unknown', pass: null, next_action: null }));
    renderWithProviders(<CheckInScreen me={me} />);
    const input = screen.getByLabelText('Código del pase') as HTMLInputElement;
    typeCode();
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(input.value).toBe(CODE);

    fireEvent.click(screen.getByRole('button', { name: 'Buscar pase' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Ese código no es un pase de MyPark.'));
    expect(input.value).toBe('');
    await waitFor(() => expect(input).toHaveFocus());
  });

  test('a 409 without a known status uses the generic line', async () => {
    stubFetch(
      scan(passScanOkFixture),
      jsonResponse(409, { error: { code: 'overflow_pass.invalid_state', message: 'x', details: {} }, meta: { request_id: 'r' } }),
      jsonResponse(200, successBody(me)),
    );
    renderWithProviders(<CheckInScreen me={me} />);
    typeCode();
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('El estado del pase cambió. Escanéalo de nuevo.');
    expect(alert).not.toHaveTextContent('Ahora');
  });

  test('without BarcodeDetector the camera button is hidden and the manual form stays', () => {
    renderWithProviders(<CheckInScreen me={me} />);
    expect(screen.queryByRole('button', { name: 'Escanear pase' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Código del pase')).toBeInTheDocument();
    expect(screen.getByText(/no puede escanear/)).toBeInTheDocument();
  });

  test('camera permission denied shows the manual-entry hint', async () => {
    vi.stubGlobal('BarcodeDetector', class { detect = vi.fn(); });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError')) },
      configurable: true,
    });
    renderWithProviders(<CheckInScreen me={me} />);
    fireEvent.click(screen.getByRole('button', { name: 'Escanear pase' }));
    expect(await screen.findByText(/No pudimos usar la cámara/)).toBeInTheDocument();
    expect(screen.getByLabelText('Código del pase')).toBeInTheDocument();
  });

  test('the screen fits 360 px: no fixed widths and the video and text wrap', () => {
    const { container } = renderWithProviders(<CheckInScreen me={me} />);
    const classes = Array.from(container.querySelectorAll('[class]')).flatMap((el) => el.getAttribute('class')!.split(/\s+/));
    expect(classes.filter((c) => /^(min-)?w-\[\d+px\]$/.test(c) || /^w-\d{2,}$/.test(c))).toEqual([]);
  });
});
