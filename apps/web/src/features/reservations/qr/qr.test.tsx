import { reservationSchema } from '@mypark/contracts';
import {
  errorBody,
  listBody,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationQrFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import QRCode from 'qrcode';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { reservationKeys } from '../keys';
import { DevCopyButton } from './DevCopyButton';
import { QrCode } from './QrCode';
import { QrPanel } from './QrPanel';

const TOKEN = reservationQrFixture.token;
const confirmed = reservationSchema.parse(reservationConfirmedFixture);
const checkedIn = reservationSchema.parse(reservationCheckedInFixture);
const STARTS = Date.parse(confirmed.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const ENDS = Date.parse(confirmed.hold_window.ends_at);

const qrOk = () => jsonResponse(200, successBody(reservationQrFixture));
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

beforeEach(() => {
  vi.useFakeTimers({ now: STARTS + 60_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('QrCode', () => {
  test('draws one path and never renders the token as text', () => {
    const { container } = renderWithProviders(<QrCode token={TOKEN} />);
    expect(container.querySelectorAll('path')).toHaveLength(1);
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(screen.getByRole('img', { name: 'QR de tu reserva' })).toBeInTheDocument();
  });

  test('the matrix has the golden module count for the fixture token at level M', () => {
    // Level-M version 5 holds about 84 bytes in byte mode, so a real 86-character token needs version 6 (41 modules). The
    // fixture reaches version 5 (17 + 4 * 5 = 37 modules) thanks to its long uppercase/digit runs (plus a 4-module quiet zone each side).
    // The literal is the cross-client contract (the mobile smoke test asserts the same 37).
    expect(QRCode.create(TOKEN, { errorCorrectionLevel: 'M' }).modules.size).toBe(37);
    const { container } = renderWithProviders(<QrCode token={TOKEN} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 45 45');
    // A whole number of pixels per module (5 x 45), so a barrier scanner sees uniform modules.
    expect(svg?.getAttribute('width')).toBe('225');
    expect(svg?.getAttribute('height')).toBe('225');
  });
});

describe('QrPanel', () => {
  test('QR panel shows the space under the code', async () => {
    stubFetch(qrOk());
    renderWithProviders(<QrPanel reservation={confirmed} now={STARTS + 60_000} />);
    await flush();
    expect(screen.getByText(/Tu espacio: E087/)).toBeInTheDocument();
  });

  test('before the window the code is faded under a lock badge with the opening time', async () => {
    vi.setSystemTime(STARTS - 60_000);
    stubFetch(qrOk());
    const { container } = renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    expect(screen.getByText('Abre a las 10:45 a. m.')).toBeInTheDocument();
    expect(container.querySelector('[data-faded="true"]')).not.toBeNull();
    expect(screen.queryByText('Muéstralo en la barrera de entrada')).toBeNull();
  });

  test('in the window it shows the full code, the barrier text and the closing time', async () => {
    stubFetch(qrOk());
    const { container } = renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeInTheDocument();
    expect(screen.getByText('Válido hasta las 11:20 a. m.')).toBeInTheDocument();
    expect(container.querySelector('[data-faded="true"]')).toBeNull();
    expect(container.querySelectorAll('[role="img"] path')).toHaveLength(1);
  });

  test('inside shows the checked-in text', async () => {
    stubFetch(qrOk());
    renderWithProviders(<QrPanel reservation={checkedIn} now={Date.now()} />);
    await flush();
    expect(screen.getByText('Estás en el parqueo. Usa este QR en la caja y en la salida')).toBeInTheDocument();
  });

  test('closed hides the code and does not ask for a token', async () => {
    const mock = stubFetch(qrOk());
    const { container } = renderWithProviders(<QrPanel reservation={confirmed} now={ENDS + 1} />);
    await flush();
    expect(screen.getByText('La ventana de entrada terminó')).toBeInTheDocument();
    expect(container.querySelector('[role="img"] path')).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });

  test('the phase follows the clock passed in', async () => {
    stubFetch(qrOk());
    const view = renderWithProviders(<QrPanel reservation={confirmed} now={STARTS - 1} />);
    await flush();
    expect(screen.getByText('Abre a las 10:45 a. m.')).toBeInTheDocument();
    view.rerender(<QrPanel reservation={confirmed} now={STARTS} />);
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeInTheDocument();
  });

  test('other statuses ask for nothing and draw nothing', async () => {
    const mock = stubFetch(qrOk());
    const { container } = renderWithProviders(<QrPanel reservation={{ ...confirmed, status: 'cancelled' }} now={Date.now()} />);
    await flush();
    expect(container.querySelector('[role="img"]')).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });

  test('a 409 invalid_state ends loading, draws nothing, asks once and refreshes the lists', async () => {
    const mock = stubFetch(jsonResponse(409, errorBody('reservation.invalid_state')), jsonResponse(200, listBody([], 5)));
    const remove = vi.spyOn(QueryClient.prototype, 'removeQueries');
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const { container } = renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    expect(mock).toHaveBeenCalledWith(`/api/v1/reservations/${confirmed.id}/qr`, expect.anything());
    expect(container.querySelector('[role="img"] path')).toBeNull();
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(remove).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(container.innerHTML).toBe('');
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/qr'))).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: reservationKeys.active });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: reservationKeys.one(confirmed.id) });
  });

  test('the query is configured with gcTime 0 and staleTime Infinity', async () => {
    stubFetch(qrOk());
    const spy = vi.spyOn(QueryClient.prototype, 'getQueryCache');
    renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    const queries = spy.mock.results.flatMap((r) => (r.value as ReturnType<QueryClient['getQueryCache']>).findAll({ queryKey: reservationKeys.qr(confirmed.id) }));
    expect(queries.length).toBeGreaterThan(0);
    expect(queries[0]!.options.gcTime).toBe(0);
    expect(queries[0]!.observers[0]!.options.staleTime).toBe(Infinity);
  });

  test('the token never reaches the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    stubFetch(qrOk());
    renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
  });
});

describe('DevCopyButton', () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  });

  test('is absent unless the flag is true', () => {
    vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', 'false');
    const { container } = renderWithProviders(<DevCopyButton token={TOKEN} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('renders with the flag on in a production build', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', 'true');
    renderWithProviders(<DevCopyButton token={TOKEN} />);
    expect(screen.getByRole('button', { name: /copiar código qr/i })).toBeVisible();
  });

  test.each([undefined, 'false', 'TRUE', '1', ''])('never renders when the flag is %j', (flag) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', flag);
    const { container } = renderWithProviders(<DevCopyButton token={TOKEN} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('copies the token and confirms for 3 s', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', 'true');
    vi.stubEnv('NODE_ENV', 'development');
    renderWithProviders(<DevCopyButton token={TOKEN} />);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Copiar código QR' })));
    expect(writeText).toHaveBeenCalledWith(TOKEN);
    expect(screen.getByText('Código copiado')).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_999)));
    expect(screen.getByText('Código copiado')).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    expect(screen.queryByText('Código copiado')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copiar código QR' })).toBeInTheDocument();
  });

  test('the panel renders the button only when the gate is open', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', 'true');
    vi.stubEnv('NODE_ENV', 'development');
    stubFetch(qrOk());
    renderWithProviders(<QrPanel reservation={confirmed} now={Date.now()} />);
    await flush();
    expect(screen.getByRole('button', { name: 'Copiar código QR' })).toBeInTheDocument();
  });
});
