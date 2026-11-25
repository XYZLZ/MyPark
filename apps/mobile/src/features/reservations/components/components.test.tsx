import { RESERVATION_STATUSES } from '@mypark/contracts';
import {
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationCancelledRefundedFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
} from '@mypark/contracts/fixtures';
import { fireEvent, screen } from '@testing-library/react-native';
import { View } from 'react-native';

import { renderScreen } from '@/testing/render';
import esDO from '@/lib/i18n/locales/es-DO.json';

import { DateChips } from './DateChips';
import { RefundLine } from './RefundLine';
import { ReservationStatusPill } from './ReservationStatusPill';
import { StaySummary } from './StaySummary';
import { TimeStepper } from './TimeStepper';

// es-DO times use narrow no-break spaces (`a. m.`); compare on plain spaces.
const normalize = (text: string) => text.replace(/[\s  ]+/g, ' ');
const textOf = (node: unknown): string =>
  typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' && 'children' in node ? textOf((node as { children: unknown }).children) : '';

describe('ReservationStatusPill', () => {
  test.each(RESERVATION_STATUSES)('each status pill shows its text and a hidden mark: %s', async (status) => {
    await renderScreen(<ReservationStatusPill status={status} />, { language: 'es-DO' });
    expect(screen.getByText(esDO.reservations.status[status])).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).toContain('"accessibilityElementsHidden":true');
  });
});

describe('RefundLine', () => {
  test('covers pending, succeeded with date, failed and none_after_arrival', async () => {
    await renderScreen(<RefundLine reservation={reservationCancelledRefundPendingFixture} />, { language: 'es-DO' });
    expect(screen.getByText('Reembolso en proceso')).toBeTruthy();

    await renderScreen(<RefundLine reservation={reservationCancelledRefundedFixture} />, { language: 'es-DO' });
    // 2026-11-30T20:00:05Z is Monday 30 Nov in Santo Domingo.
    expect(screen.getByText('Reembolsado el lun 30 nov')).toBeTruthy();

    const failed = {
      ...reservationCancelledRefundPendingFixture,
      refund: { ...reservationCancelledRefundPendingFixture.refund, status: 'failed' as const },
    };
    await renderScreen(<RefundLine reservation={failed} />, { language: 'es-DO' });
    expect(screen.getByText('Reembolso con problema; lo estamos revisando')).toBeTruthy();

    await renderScreen(<RefundLine reservation={reservationCancelledNoRefundFixture} />, { language: 'es-DO' });
    expect(screen.getByText('Sin reembolso (cancelada después de la llegada)')).toBeTruthy();

    await renderScreen(<RefundLine reservation={{ ...reservationCancelledNoRefundFixture, refund_reason: 'admin_override' }} />, { language: 'es-DO' });
    expect(screen.getByText('El costo de la reserva no se reembolsa')).toBeTruthy();
  });

  test('renders nothing when there is no refund to report, or the empty slot', async () => {
    await renderScreen(<RefundLine reservation={reservationConfirmedFixture} />);
    expect(screen.queryByText(/refund/i)).toBeNull();
    await renderScreen(<RefundLine reservation={reservationConfirmedFixture} empty={<View testID="dash" />} />);
    expect(screen.getByTestId('dash')).toBeTruthy();
  });
});

describe('StaySummary', () => {
  test('prints entry, exit and the amount paid at the pay station', async () => {
    await renderScreen(<StaySummary stay={reservationCompletedFixture.stay} />, { language: 'es-DO' });
    // 15:02Z and 17:40Z are 11:02 a. m. and 1:40 p. m. in Santo Domingo.
    expect(normalize(textOf(screen.toJSON()))).toBe('Entraste 11:02 a. m. · Saliste 1:40 p. m. · Pagaste RD$75.00 en caja');
  });

  test('prints nothing while the car is still inside', async () => {
    await renderScreen(<StaySummary stay={{ entered_at: '2026-12-01T15:02:00Z', exited_at: null, parking_paid_cents: 0 }} />);
    expect(screen.queryByText(/entered/)).toBeNull();
  });
});

describe('DateChips', () => {
  // 2026-12-01 11:00 in Santo Domingo (a Tuesday).
  const now = Date.parse('2026-12-01T15:00:00Z');
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];

  test('wraps, marks the selected chip as checked and names Hoy and Mañana with their dates', async () => {
    const onChange = jest.fn();
    await renderScreen(<DateChips days={days} value="2026-12-02" onChange={onChange} now={now} />, { language: 'es-DO' });

    const group = screen.getByLabelText('Fecha de llegada');
    expect(group.props.accessibilityRole).toBe('radiogroup');
    expect(group.props.horizontal).toBeUndefined();
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Hoy, mar 1' })).toBeTruthy();
    const tomorrow = screen.getByRole('radio', { name: 'Mañana, mié 2' });
    expect(tomorrow.props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByRole('radio', { name: 'Hoy, mar 1' }).props.accessibilityState).toMatchObject({ checked: false });
    // Later days read weekday over day and month.
    expect(screen.getByRole('radio', { name: 'jue, 3 dic' })).toBeTruthy();

    await fireEvent.press(screen.getByRole('radio', { name: 'jue, 3 dic' }));
    expect(onChange).toHaveBeenCalledWith('2026-12-03');
  });
});

describe('TimeStepper', () => {
  const format = (value: number) => `:${String(value).padStart(2, '0')}`;

  test('is adjustable, speaks its value and steps through the values', async () => {
    const onChange = jest.fn();
    await renderScreen(<TimeStepper label="Minutos" values={[0, 5, 10]} value={5} onChange={onChange} format={format} decrementLabel="5 minutos menos" incrementLabel="5 minutos más" />);

    const stepper = screen.getByRole('adjustable', { name: 'Minutos' });
    expect(stepper.props.accessibilityValue).toMatchObject({ text: ':05' });
    expect(stepper.props.accessibilityActions).toEqual([{ name: 'increment' }, { name: 'decrement' }]);

    await fireEvent(stepper, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(onChange).toHaveBeenLastCalledWith(10);
    await fireEvent(stepper, 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
    expect(onChange).toHaveBeenLastCalledWith(0);

    await fireEvent.press(screen.getByTestId('stepper-increment'));
    expect(onChange).toHaveBeenLastCalledWith(10);
  });

  test('stops at the ends instead of wrapping', async () => {
    const onChange = jest.fn();
    await renderScreen(<TimeStepper label="Hora" values={[9, 10]} value={10} onChange={onChange} format={String} decrementLabel="Una hora menos" incrementLabel="Una hora más" />);
    await fireEvent(screen.getByRole('adjustable'), 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    await fireEvent.press(screen.getByTestId('stepper-increment'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('stepper-increment').props.accessibilityState).toMatchObject({ disabled: true });
  });
});
