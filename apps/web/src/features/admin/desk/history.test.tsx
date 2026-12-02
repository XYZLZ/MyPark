import { deskEntryFixtures } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { DeskHistory } from './DeskHistory';

const page = (items: unknown[]) => jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 25, next_cursor: null } } });
const urlOf = (call: unknown[]) => new URL(String(call[0]), 'http://x');

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DeskHistory', () => {
  test('desk history lists tickets and passes and filters by kind', async () => {
    const fetchMock = stubFetch(async (url) => {
      const kind = new URL(url, 'http://x').searchParams.get('kind');
      return page(deskEntryFixtures.filter((entry) => kind === null || entry.kind === kind));
    });
    renderWithProviders(<DeskHistory />);

    const table = await screen.findByRole('table', { name: 'Historial del mostrador' });
    for (const header of ['Hora', 'Tipo', 'Placa', 'Lugar', 'Entrega', 'Admin', 'Estado']) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const pass = rows.find((row) => within(row).queryByText('Parqueo Plaza Colonial'))!;
    expect(within(pass).getByText('Pase')).toBeInTheDocument();
    expect(within(pass).getByText('Por correo')).toBeInTheDocument();
    expect(within(pass).getByText('Luis Matos')).toBeInTheDocument();
    expect(within(pass).getByText('Emitido')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Ticket')).toBeInTheDocument();
    // Never a code.
    expect(table.textContent).not.toMatch(/ABCD|MPPASS/);

    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'pass' } });
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => urlOf(call).searchParams.get('kind') === 'pass')).toBe(true));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Historial del mostrador' })).getAllByRole('row')).toHaveLength(2));
    expect(urlOf(fetchMock.mock.calls[0]!).pathname).toBe('/api/admin/v1/desk/history');
  });
});
