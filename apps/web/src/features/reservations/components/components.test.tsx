import { screen } from '@testing-library/react';
import { RESERVATION_STATUSES } from '@mypark/contracts';
import {
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationCancelledRefundedFixture,
  reservationCompletedFixture,
  reservationAssigningFixture,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
} from '@mypark/contracts/fixtures';
import { describe, expect, test } from 'vitest';
import esDO from '@/i18n/messages/es-DO.json';
import { renderWithProviders } from '@/testing/render';
import { AssignedSpace } from './AssignedSpace';
import { RefundLine } from './RefundLine';
import { ReservationStatusPill } from './ReservationStatusPill';
import { StaySummary } from './StaySummary';

const normalize = (text: string | null) => (text ?? '').replace(/[\s  ]+/g, ' ');

describe('ReservationStatusPill', () => {
  test.each(RESERVATION_STATUSES)('each status pill shows its text and an icon: %s', (status) => {
    const { container } = renderWithProviders(<ReservationStatusPill status={status} />);
    expect(screen.getByText(esDO.reservations.status[status])).toBeInTheDocument();
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('RefundLine', () => {
  test('RefundLine covers pending, succeeded with date, failed and none_after_arrival', () => {
    const view = renderWithProviders(<RefundLine reservation={reservationCancelledRefundPendingFixture} />);
    expect(screen.getByText('Reembolso en proceso')).toBeInTheDocument();

    view.rerender(<RefundLine reservation={reservationCancelledRefundedFixture} />);
    // 2026-11-30T20:00:05Z is Monday 30 Nov in Santo Domingo.
    expect(normalize(view.container.textContent)).toBe('Reembolsado el lun 30 nov');

    const failed = {
      ...reservationCancelledRefundPendingFixture,
      refund: { ...reservationCancelledRefundPendingFixture.refund, status: 'failed' as const },
    };
    view.rerender(<RefundLine reservation={failed} />);
    expect(screen.getByText('Reembolso con problema; lo estamos revisando')).toBeInTheDocument();

    view.rerender(<RefundLine reservation={reservationCancelledNoRefundFixture} />);
    expect(screen.getByText('Sin reembolso (cancelada después de la llegada)')).toBeInTheDocument();

    view.rerender(<RefundLine reservation={{ ...reservationCancelledNoRefundFixture, refund_reason: 'admin_override' }} />);
    expect(screen.getByText('El costo de la reserva no se reembolsa')).toBeInTheDocument();
  });

  test('renders nothing when there is no refund to report', () => {
    const { container } = renderWithProviders(<RefundLine reservation={reservationConfirmedFixture} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('StaySummary', () => {
  test('StaySummary prints entry, exit and the amount paid at the pay station', () => {
    const { container } = renderWithProviders(<StaySummary stay={reservationCompletedFixture.stay} />);
    // 15:02Z and 17:40Z are 11:02 a. m. and 1:40 p. m. in Santo Domingo.
    expect(normalize(container.textContent)).toBe('Entraste 11:02 a. m. · Saliste 1:40 p. m. · Pagaste RD$75.00 en caja');
  });

  test('prints nothing while the car is still inside', () => {
    const { container } = renderWithProviders(
      <StaySummary stay={{ entered_at: '2026-12-01T15:02:00Z', exited_at: null, parking_paid_cents: 0 }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AssignedSpace', () => {
  test('assigned: the space line, the map link and the note', () => {
    renderWithProviders(<AssignedSpace reservation={reservationConfirmedFixture} />);
    expect(normalize(screen.getByText(/Tu espacio:/).textContent)).toBe('Tu espacio: E087 · Nivel 2 · Bloque A');
    expect(screen.getByRole('link', { name: 'Ver en el mapa: E087' })).toHaveAttribute('href', '/es-DO?level=N2&space=E087#lot-map');
    expect(screen.getByText('Si alguien lo ocupa, te asignamos otro y te avisamos')).toBeInTheDocument();
  });

  test('one persistent polite live region for both states, none in the compact line', () => {
    const view = renderWithProviders(<AssignedSpace reservation={reservationAssigningFixture} />);
    const region = view.container.querySelector('[aria-live="polite"]');
    expect(region).not.toBeNull();
    view.rerender(<AssignedSpace reservation={reservationConfirmedFixture} />);
    expect(view.container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region).toHaveTextContent('Tu espacio: E087');
    view.rerender(<AssignedSpace reservation={reservationConfirmedFixture} compact />);
    expect(view.container.querySelector('[aria-live]')).toBeNull();
    expect(view.container.querySelector('[role="status"]')).toBeNull();
  });

  test('assigning: the waiting copy and no link', () => {
    renderWithProviders(<AssignedSpace reservation={reservationAssigningFixture} />);
    expect(screen.getByText('Asignando espacio…')).toBeInTheDocument();
    expect(screen.getByText('Tu espacio se asignará al liberarse uno')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  test('renders nothing once the car is inside', () => {
    const { container } = renderWithProviders(<AssignedSpace reservation={reservationCheckedInFixture} />);
    expect(container).toBeEmptyDOMElement();
  });
});
