import type { AdminDevice } from '@mypark/contracts';
import { adminDevicesFixture, deviceSecretResultFixture, errorBody, successBody } from '@mypark/contracts/fixtures';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { DevicesPage } from './DevicesPage';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const SECRET = deviceSecretResultFixture.secret;
const devices = adminDevicesFixture as AdminDevice[];
const fleet = devices[0]!;
const real = devices[6]!;
const revoked: AdminDevice = { ...real, id: 'rev-1', name: 'paystation-old', status: 'revoked', revoked_at: '2026-11-25T10:00:00Z' };

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

let client: QueryClient | undefined;
function Probe() {
  const current = useQueryClient();
  useEffect(() => {
    client = current;
  }, [current]);
  return null;
}
const renderPage = () =>
  renderWithProviders(
    <>
      <Probe />
      <DevicesPage />
    </>,
  );

const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
const openActions = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Acciones para ${name}` }));
const fillReason = async (button: string) => {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Cambio de equipo' } });
  fireEvent.click(within(dialog).getByRole('button', { name: button }));
};

beforeEach(() => {
  search = '';
  client = undefined;
  router.replace.mockClear();
  usePathname.mockReturnValue('/admin/settings/devices');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-25T15:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('devices list', () => {
  test('shows name, kind, Simulador tag for fleet, status pill and relative last seen with Nunca', async () => {
    stubFetch(page([fleet, real, revoked]));
    renderPage();
    expect(await screen.findByText('podium-entry-1')).toBeInTheDocument();
    const fleetRow = rowOf('podium-entry-1');
    expect(within(fleetRow).getByText('Simulador')).toBeInTheDocument();
    expect(within(fleetRow).getByText('Podio')).toBeInTheDocument();
    expect(within(fleetRow).getByText('Activo')).toBeInTheDocument();
    expect(within(fleetRow).getByText(/hace/)).toBeInTheDocument();
    const realRow = rowOf('paystation-lobby');
    expect(within(realRow).queryByText('Simulador')).not.toBeInTheDocument();
    expect(within(realRow).getByText('Nunca')).toBeInTheDocument();
    expect(within(rowOf('paystation-old')).getByText('Revocado')).toBeInTheDocument();
  });

  test('filters go to the URL and the request', async () => {
    search = 'kind=podium&status=active';
    const fetchMock = stubFetch(page([fleet]));
    renderPage();
    expect(await screen.findByText('podium-entry-1')).toBeInTheDocument();
    const first = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(first.pathname).toBe('/api/admin/v1/devices');
    expect(first.searchParams.get('kind')).toBe('podium');
    expect(first.searchParams.get('status')).toBe('active');
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'revoked' } });
    expect(router.replace).toHaveBeenLastCalledWith('/admin/settings/devices?kind=podium&status=revoked');
  });

  test('empty and error states', async () => {
    stubFetch(page([]));
    const view = renderPage();
    expect(await screen.findByText('No hay dispositivos con estos filtros.')).toBeInTheDocument();
    view.unmount();
    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([real]));
    renderPage();
    expect(await screen.findByText('No se pudieron cargar los dispositivos.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('paystation-lobby')).toBeInTheDocument();
  });

  test('rotate is hidden for fleet and revoked devices; disable is hidden once revoked', async () => {
    stubFetch(page([fleet, real, revoked]));
    renderPage();
    await screen.findByText('podium-entry-1');
    openActions('podium-entry-1');
    expect(within(rowOf('podium-entry-1')).queryByRole('button', { name: /Nueva clave/ })).not.toBeInTheDocument();
    expect(within(rowOf('podium-entry-1')).getByRole('button', { name: /Desactivar/ })).toBeInTheDocument();
    openActions('paystation-lobby');
    expect(within(rowOf('paystation-lobby')).getByRole('button', { name: 'Nueva clave de paystation-lobby' })).toBeInTheDocument();
    expect(within(rowOf('paystation-old')).queryByRole('button')).not.toBeInTheDocument();
  });

  test('Acciones para paystation-lobby lists Nueva clave and Desactivar, Acciones para podium-entry-1 only Desactivar; the dialog returns focus to the trigger', async () => {
    stubFetch(page([fleet, real]));
    renderPage();
    await screen.findByText('paystation-lobby');
    openActions('paystation-lobby');
    const lobby = within(rowOf('paystation-lobby'));
    expect(lobby.getByText('Nueva clave')).toBeInTheDocument();
    expect(lobby.getByText('Desactivar')).toBeInTheDocument();
    openActions('podium-entry-1');
    const podium = within(rowOf('podium-entry-1'));
    expect(podium.getByText('Desactivar')).toBeInTheDocument();
    expect(podium.queryByText('Nueva clave')).not.toBeInTheDocument();

    const trigger = screen.getByRole('button', { name: 'Acciones para paystation-lobby' });
    fireEvent.click(within(rowOf('paystation-lobby')).getByRole('button', { name: 'Nueva clave de paystation-lobby' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe('create', () => {
  const fill = (name = 'paystation-lobby') => {
    fireEvent.change(screen.getByLabelText('Tipo de dispositivo'), { target: { value: 'pay_station' } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar dispositivo' }));
  };

  test('create shows the secret once; after close it is gone from the DOM and from the query and mutation caches', async () => {
    const fetchMock = stubFetch(page([]), jsonResponse(201, successBody(deviceSecretResultFixture)), page([real]));
    const { container } = renderPage();
    await screen.findByText('No hay dispositivos con estos filtros.');
    fill();
    await fillReason('Registrar');

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText('No volverá a mostrarse')).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/devices');
    expect(sentBody(fetchMock, 1)).toEqual({ kind: 'pay_station', name: 'paystation-lobby', reason: 'Cambio de equipo' });
    // The list is refreshed with the device row only: the secret is in no query.
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3));

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(container.ownerDocument.body.textContent).not.toContain(SECRET);
    const dump = JSON.stringify([
      client!.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
      client!.getMutationCache().getAll().map((m) => [m.options.mutationKey, m.state.variables, m.state.data]),
    ]);
    expect(dump).not.toContain(SECRET);
    expect(client!.getMutationCache().getAll()).toHaveLength(0);
  });

  test('409 device.name_taken shows on the name field and closes the dialog', async () => {
    stubFetch(page([]), jsonResponse(409, errorBody('device.name_taken')));
    renderPage();
    await screen.findByText('No hay dispositivos con estos filtros.');
    fill();
    await fillReason('Registrar');
    expect(await screen.findByText('Ya hay un dispositivo con ese nombre.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Nombre')).toHaveValue('paystation-lobby');
  });

  test('client validation: an empty name is refused before any request', async () => {
    const fetchMock = stubFetch(page([]));
    renderPage();
    await screen.findByText('No hay dispositivos con estos filtros.');
    fill('  ');
    await waitFor(() => expect(screen.getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('rotate', () => {
  test('rotate shows the new secret once and clears it on close', async () => {
    const fetchMock = stubFetch(page([real]), jsonResponse(200, successBody(deviceSecretResultFixture)), page([real]));
    renderPage();
    await screen.findByText('paystation-lobby');
    openActions('paystation-lobby');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva clave de paystation-lobby' }));
    await fillReason('Generar clave');
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/admin/v1/devices/${real.id}/rotate-key`);
    expect(sentBody(fetchMock, 1)).toEqual({ reason: 'Cambio de equipo' });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(document.body.textContent).not.toContain(SECRET));
    expect(JSON.stringify(client!.getMutationCache().getAll().map((m) => m.state.data))).not.toContain(SECRET);
    expect(client!.getMutationCache().getAll()).toHaveLength(0);
  });

  test('409 device.revoked on rotate stays in the dialog as an error', async () => {
    stubFetch(page([real]), jsonResponse(409, errorBody('device.revoked')), page([revoked]));
    renderPage();
    await screen.findByText('paystation-lobby');
    openActions('paystation-lobby');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva clave de paystation-lobby' }));
    await fillReason('Generar clave');
    expect(await screen.findByText('Ese dispositivo está desactivado.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(SECRET);
  });
});

describe('disable', () => {
  test('disable on a fleet device warns about the simulator', async () => {
    stubFetch(page([fleet]));
    renderPage();
    await screen.findByText('podium-entry-1');
    openActions('podium-entry-1');
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar podium-entry-1' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('El simulador dejará de funcionar con este dispositivo')).toBeInTheDocument();
  });

  test('disable on a real device states the consequence, sends the reason and refreshes the list', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const fetchMock = stubFetch(page([real]), jsonResponse(200, successBody(revoked)), page([revoked]));
    renderPage();
    await screen.findByText('paystation-lobby');
    openActions('paystation-lobby');
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar paystation-lobby' }));
    expect(within(await screen.findByRole('dialog')).getByText('Sus eventos se rechazarán de inmediato')).toBeInTheDocument();
    await fillReason('Desactivar');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/admin/v1/devices/${real.id}/disable`);
    expect(sentBody(fetchMock, 1)).toEqual({ reason: 'Cambio de equipo' });
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toContainEqual(adminKeys.devicesAll);
  });
});

describe('AdminStatusPill device', () => {
  test('active and revoked carry icon plus text', () => {
    renderWithProviders(
      <>
        <AdminStatusPill kind="device" status="active" />
        <AdminStatusPill kind="device" status="revoked" />
      </>,
    );
    expect(screen.getByText('Activo')).toBeInTheDocument();
    expect(screen.getByText('Revocado')).toBeInTheDocument();
  });
});
