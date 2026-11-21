import { blockedNoShowsErrorFixture, errorBody, reservationCheckedInFixture, reservationConfirmedFixture, reservationPendingFixture } from '@mypark/contracts/fixtures';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { router } from '@/testing/navigation';
import { jsonResponse } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import esDO from '@/i18n/messages/es-DO.json';
import { ReserveForm } from './ReserveForm';
import { advance, api, LOT_ID, normalize, NOW, R, settle, installFakeClock } from './test-utils';

installFakeClock();

const renderForm = () => renderWithProviders(<ReserveForm lotId={LOT_ID} now={() => NOW} />);
const next = () => screen.getByRole('button', { name: R.continue });

async function ready() {
  renderForm();
  await settle();
}

describe('ReserveForm blocked and resume', () => {
  test('blocked_no_shows replaces the form with the date', async () => {
    api({ quote: () => jsonResponse(403, blockedNoShowsErrorFixture) });
    await ready();

    expect(normalize(document.body.textContent)).toContain('No puedes reservar hasta el mar 8 dic, 12:00 a. m.');
    expect(screen.getByRole('alert').querySelector('strong')).toHaveTextContent('No puedes reservar hasta el mar 8 dic, 12:00 a. m.');
    expect(screen.getByText(esDO.reservations.blockedReason)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: R.continue })).not.toBeInTheDocument();
  });

  test('blocked_no_shows without a date falls back to the catalog message', async () => {
    api({ quote: () => jsonResponse(403, errorBody('reservation.blocked_no_shows')) });
    await ready();

    expect(screen.getByText(esDO.errors.reservation.blocked_no_shows)).toBeInTheDocument();
  });

  test('active_exists refetches the active list', async () => {
    const { mock } = api({ create: () => jsonResponse(409, errorBody('reservation.active_exists')) });
    await ready();
    const before = mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/reservations?')).length;
    fireEvent.click(next());
    await advance(0);
    await advance(0);

    expect(mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/reservations?')).length).toBe(before + 1);
  });

  test('a pending_payment active reservation resumes step 2', async () => {
    api({ active: [reservationPendingFixture] });
    await ready();

    expect(router.replace).toHaveBeenCalledWith(`/reservations/${reservationPendingFixture.id}/pay`);
    expect(screen.queryByRole('button', { name: R.continue })).not.toBeInTheDocument();
  });

  test('a confirmed active reservation shows Ya tienes una reserva activa', async () => {
    api({ active: [reservationConfirmedFixture] });
    await ready();

    expect(screen.getByText(R.activeExists)).toBeInTheDocument();
    // The existing reservation's day, time and plate (2026-12-01T15:00Z is 11:00 a. m. in Santo Domingo).
    expect(normalize(document.body.textContent)).toContain('mar 1 dic, 11:00 a. m. · A123456. Solo puedes tener una a la vez.');
    expect(screen.getByRole('link', { name: R.activeLink })).toHaveAttribute('href', '/es-DO/reservations');
    expect(screen.queryByRole('button', { name: R.continue })).not.toBeInTheDocument();
  });

  test('a checked_in active reservation does not block the form', async () => {
    api({ active: [reservationCheckedInFixture] });
    await ready();

    expect(next()).toBeEnabled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  test('no vehicles shows Agrega un vehículo para reservar with a link', async () => {
    api({ vehicles: [] });
    await ready();

    expect(screen.getByText(R.vehicle.none)).toBeInTheDocument();
    expect(screen.getByText(R.vehicle.noneBody)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: R.vehicle.add })).toHaveAttribute('href', '/es-DO/vehicles/new');
    expect(screen.queryByRole('button', { name: R.continue })).not.toBeInTheDocument();
  });

  test('vehicle.not_found refetches vehicles', async () => {
    const { mock } = api({ create: () => jsonResponse(404, errorBody('vehicle.not_found')) });
    await ready();
    const count = () => mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/vehicles')).length;
    const before = count();
    fireEvent.click(next());
    await advance(0);
    await advance(0);
    expect(count()).toBe(before + 1);
  });

  test('lot.not_found on the quote refreshes the route once', async () => {
    api({ quote: () => jsonResponse(404, errorBody('lot.not_found')) });
    await ready();
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
