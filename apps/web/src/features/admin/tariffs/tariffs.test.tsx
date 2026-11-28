import type { TariffVersion } from '@mypark/contracts';
import { errorBody, successBody, tariffVersionsFixture } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { TariffsPage } from './TariffsPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = (items: unknown[]) => jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: null } } });

type Handler = Response | (() => Response);
function stubApi(routes: Record<string, Handler>) {
  return stubFetch(async (url, init) => {
    const path = new URL(url, 'http://x').pathname;
    const found = routes[`${init.method ?? 'GET'} ${path}`];
    if (found === undefined) return page([]);
    return typeof found === 'function' ? found() : found.clone();
  });
}
const posts = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

async function confirmWithReason(reason = 'Ajuste de temporada') {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
}

const LIST = 'GET /api/admin/v1/tariffs';
const CREATE = 'POST /api/admin/v1/tariffs';

describe('TariffForm', () => {
  test('tariff form prefills from the current version and sends centavos', async () => {
    const mock = stubApi({ [LIST]: page(tariffVersionsFixture), [CREATE]: jsonResponse(201, successBody(tariffVersionsFixture[0])) });
    renderWithProviders(<TariffsPage />);

    const first = await screen.findByLabelText('Primera hora (RD$)');
    expect(first).toHaveValue(50);
    expect((first as HTMLInputElement).value).toBe('50.00');
    expect(screen.getByLabelText('Gracia de salida (min)')).toHaveValue(10);

    fireEvent.change(first, { target: { value: '75.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    await confirmWithReason();

    await waitFor(() => expect(posts(mock)).toHaveLength(1));
    const body = bodyOf(posts(mock)[0]!);
    expect(body).toMatchObject({ first_hour_cents: 7550, additional_hour_cents: 2500, daily_cap_cents: 40000, exit_grace_minutes: 10, reason: 'Ajuste de temporada' });
    expect(body).not.toHaveProperty('effective_from');
  });

  test('daily cap below first hour blocks submit with validation.gte_field', async () => {
    const mock = stubApi({ [LIST]: page(tariffVersionsFixture) });
    renderWithProviders(<TariffsPage />);

    fireEvent.change(await screen.findByLabelText('Tope diario (RD$)'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));

    expect(await screen.findByText('No puede ser menor que el otro valor.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(mock)).toHaveLength(0);
  });

  test('a money field above its bound says so in pesos', async () => {
    stubApi({ [LIST]: page(tariffVersionsFixture) });
    renderWithProviders(<TariffsPage />);

    fireEvent.change(await screen.findByLabelText('Hora adicional (RD$)'), { target: { value: '100001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));

    expect(await screen.findByText(/Debe ser como máximo RD\$\s?100,000\.00\./)).toBeInTheDocument();
  });

  test('scheduling converts America/Santo_Domingo local time to UTC ISO', async () => {
    const mock = stubApi({ [LIST]: page(tariffVersionsFixture), [CREATE]: jsonResponse(201, successBody(tariffVersionsFixture[1])) });
    renderWithProviders(<TariffsPage />);

    await screen.findByLabelText('Primera hora (RD$)');
    fireEvent.click(screen.getByLabelText('Programar'));
    fireEvent.change(screen.getByLabelText('Fecha y hora (Santo Domingo)'), { target: { value: '2026-12-05T10:00' } });
    expect(screen.getByText(/Aplicará desde .*estadías en curso conservan su tarifa/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    await confirmWithReason();

    await waitFor(() => expect(posts(mock)).toHaveLength(1));
    const sent = bodyOf(posts(mock)[0]!).effective_from as string;
    expect(new Date(sent).toISOString()).toBe('2026-12-05T14:00:00.000Z');
  });

  test('scheduling with no date asks for a complete one and sends nothing', async () => {
    const mock = stubApi({ [LIST]: page(tariffVersionsFixture) });
    renderWithProviders(<TariffsPage />);

    await screen.findByLabelText('Primera hora (RD$)');
    fireEvent.click(screen.getByLabelText('Programar'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));

    expect(await screen.findByText('Elige una fecha y hora completas.')).toBeInTheDocument();
    expect(posts(mock)).toHaveLength(0);
  });

  test('server tariff.effective_from_invalid taken shows on the date field', async () => {
    stubApi({
      [LIST]: page(tariffVersionsFixture),
      [CREATE]: jsonResponse(422, errorBody('tariff.effective_from_invalid', { field: 'effective_from', reason: 'taken' })),
    });
    renderWithProviders(<TariffsPage />);

    await screen.findByLabelText('Primera hora (RD$)');
    fireEvent.click(screen.getByLabelText('Programar'));
    fireEvent.change(screen.getByLabelText('Fecha y hora (Santo Domingo)'), { target: { value: '2026-12-05T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    await confirmWithReason();

    const message = await screen.findByText('Ya hay una versión que entra en vigor en ese momento.');
    expect(screen.getByLabelText('Fecha y hora (Santo Domingo)')).toHaveAttribute('aria-invalid', 'true');
    expect(message).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a server validation.failed field lands on its input', async () => {
    stubApi({
      [LIST]: page(tariffVersionsFixture),
      [CREATE]: jsonResponse(422, errorBody('validation.failed', { fields: [{ field: 'daily_cap_cents', rule: 'gte_field', param: 'first_hour_cents' }] })),
    });
    renderWithProviders(<TariffsPage />);

    await screen.findByLabelText('Primera hora (RD$)');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    await confirmWithReason();

    expect(await screen.findByText('No puede ser menor que el otro valor.')).toBeInTheDocument();
    expect(screen.getByLabelText('Tope diario (RD$)')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('VersionHistory', () => {
  test('history shows Reemplazada for a superseded version and a diff of changed fields only', async () => {
    const base = tariffVersionsFixture[0] as TariffVersion;
    const superseded: TariffVersion = { ...base, id: 5, state: 'superseded', first_hour_cents: 6000, daily_cap_cents: 45000, effective_from: '2026-12-01T04:00:00Z' };
    stubApi({ [LIST]: page([superseded, base]) });
    renderWithProviders(<TariffsPage />);

    expect(await screen.findByText('Reemplazada')).toBeInTheDocument();
    expect(screen.getByText('Vigente')).toBeInTheDocument();

    const changes = screen.getByRole('list', { name: 'Cambios' });
    expect(within(changes).getAllByRole('listitem')).toHaveLength(2);
    expect(within(changes).getByText('Primera hora (RD$):')).toBeInTheDocument();
    expect(within(changes).getByText('Tope diario (RD$):')).toBeInTheDocument();
    expect(within(changes).queryByText('Hora adicional (RD$):')).not.toBeInTheDocument();
    expect(screen.getByText('Versión inicial')).toBeInTheDocument();
  });
});

describe('VersionHistory paging', () => {
  const base = tariffVersionsFixture[0] as TariffVersion;
  const v3: TariffVersion = { ...base, id: 3, state: 'current', first_hour_cents: 7000 };
  const v2: TariffVersion = { ...base, id: 2, state: 'superseded', first_hour_cents: 6000 };
  const v1: TariffVersion = { ...base, id: 1, state: 'superseded', first_hour_cents: 5000 };

  function stubPaged() {
    return stubFetch(async (url) => {
      const target = new URL(url, 'http://x');
      const cursor = target.searchParams.get('cursor');
      const items = cursor === null ? [v3, v2] : [v1];
      return jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 2, next_cursor: cursor === null ? 'c1' : null } } });
    });
  }

  test('versions: the last row of a non-final page says Se compara en la página siguiente', async () => {
    stubPaged();
    renderWithProviders(<TariffsPage />);

    expect(await screen.findByText('Se compara en la página siguiente')).toBeInTheDocument();
    expect(screen.queryByText('Versión inicial')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Versión inicial')).toBeInTheDocument();
    expect(screen.queryByText('Se compara en la página siguiente')).not.toBeInTheDocument();
  });

  test('versions: the form keeps the version in force after Siguiente', async () => {
    stubPaged();
    renderWithProviders(<TariffsPage />);

    const field = await screen.findByLabelText('Primera hora (RD$)');
    expect(field).toHaveValue(70);
    fireEvent.change(field, { target: { value: '99' } });

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await screen.findByText('Versión inicial');
    // The superseded v1 is on screen, but the form was not refilled from it and kept the edit.
    expect(screen.getByLabelText('Primera hora (RD$)')).toHaveValue(99);
  });
});

describe('VersionsPage rows per page', () => {
  test('versions: changing rows per page keeps the form and its unsaved edit', async () => {
    const base = tariffVersionsFixture[0] as TariffVersion;
    localStorage.clear();
    stubFetch(async (url) => {
      const limit = Number(new URL(url, 'http://x').searchParams.get('limit') ?? 25);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse(200, { data: [{ ...base, state: 'current' as const }], meta: { request_id: 'req-1', page: { limit, next_cursor: null } } });
    });
    renderWithProviders(<TariffsPage />);

    const field = await screen.findByLabelText('Primera hora (RD$)');
    fireEvent.change(field, { target: { value: '99' } });
    fireEvent.change(screen.getByLabelText('Filas por página'), { target: { value: '50' } });

    expect(screen.queryByRole('status', { name: 'Cargando versiones' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Primera hora (RD$)')).toHaveValue(99);
    await waitFor(() => expect(screen.getByLabelText('Filas por página')).toHaveValue('50'));
    expect(screen.getByLabelText('Primera hora (RD$)')).toHaveValue(99);
  });
});

describe('AdminStatusPill version', () => {
  test.each([
    ['current', 'Vigente'],
    ['scheduled', 'Programada'],
    ['superseded', 'Reemplazada'],
    ['past', 'Anterior'],
  ] as const)('%s reads %s with an icon', (status, label) => {
    const { container } = renderWithProviders(<AdminStatusPill kind="version" status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
