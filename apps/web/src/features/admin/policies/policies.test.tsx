import { errorBody, policyVersionsFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { PoliciesPage } from './PoliciesPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = (items: unknown[]) => jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: null } } });

function stubApi(routes: Record<string, Response>) {
  return stubFetch(async (url, init) => {
    const found = routes[`${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`];
    return found === undefined ? page([]) : found.clone();
  });
}
const posts = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

const LIST = 'GET /api/admin/v1/policies';
const CREATE = 'POST /api/admin/v1/policies';

describe('PolicyForm', () => {
  test('policy form: fixed fields are read-only; 12 minutes shows validation.multiple_of', async () => {
    const mock = stubApi({ [LIST]: page(policyVersionsFixture) });
    renderWithProviders(<PoliciesPage />);

    const perUser = await screen.findByLabelText('Reservas activas por conductor');
    expect(perUser).toHaveAttribute('readonly');
    expect(perUser).toHaveValue('1');
    expect(screen.getByLabelText('Bloque de reserva (min)')).toHaveAttribute('readonly');
    expect(screen.getAllByText('Fijo en la fase 1')).toHaveLength(2);

    const grace = screen.getByLabelText('Gracia de llegada (min)');
    expect(grace).toHaveAttribute('step', '5');
    fireEvent.change(grace, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));

    expect(await screen.findByText('Debe ser múltiplo de 5.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(mock)).toHaveLength(0);
  });

  test('saving sends the whole policy with the pinned values and a reason', async () => {
    const mock = stubApi({ [LIST]: page(policyVersionsFixture), [CREATE]: jsonResponse(201, successBody(policyVersionsFixture[0])) });
    renderWithProviders(<PoliciesPage />);

    fireEvent.change(await screen.findByLabelText('Cupo reservable (%)'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Más cupo en feriados' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(posts(mock)).toHaveLength(1));
    expect(bodyOf(posts(mock)[0]!)).toMatchObject({ max_reservable_pct: 45, max_active_per_user: 1, slot_min: 5, arrival_grace_min: 20, reason: 'Más cupo en feriados' });
  });

  test('server tariff.effective_from_invalid too_far shows on the date field', async () => {
    stubApi({
      [LIST]: page(policyVersionsFixture),
      [CREATE]: jsonResponse(422, errorBody('tariff.effective_from_invalid', { field: 'effective_from', reason: 'too_far' })),
    });
    renderWithProviders(<PoliciesPage />);

    await screen.findByLabelText('Cupo reservable (%)');
    fireEvent.click(screen.getByLabelText('Programar'));
    fireEvent.change(screen.getByLabelText('Fecha y hora (Santo Domingo)'), { target: { value: '2027-03-05T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Prueba de fecha' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Debe ser dentro de los próximos 30 días.')).toBeInTheDocument();
  });
});
