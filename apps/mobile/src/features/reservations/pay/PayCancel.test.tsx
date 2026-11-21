import type { Reservation } from '@mypark/contracts';
import {
  errorBody,
  payDeclinedErrorFixture,
  payPendingFixture,
  reservationExpiredUnpaidFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, type AlertButton } from 'react-native';

import esDO from '@/lib/i18n/locales/es-DO.json';
import { savedQr } from '@/services/savedQr';
import { useToastStore } from '@/store/toast';
import { notifyQuerySynchronously } from '@/testing/query';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { PayScreen } from './PayScreen';
import { advance, DUE, NOW, offline, payApi } from './test-utils';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockStack = { dispatch: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useNavigation: () => mockStack, useFocusEffect: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('../useProactiveQrSave', () => ({ saveConfirmedQr: jest.fn(async () => undefined) }));

const P = esDO.pay;
const C = esDO.reservations.cancel;
const ID = reservationPendingFixture.id;
const CANCEL_PATH = `/v1/reservations/${ID}/cancel`;
const pendingReply = () => reply(200, successBody(reservationPendingFixture));
const cancelledReservation = {
  ...reservationPendingFixture,
  status: 'cancelled',
  cancelled_at: '2026-11-30T13:03:00Z',
  cancelled_by: 'driver',
} satisfies Reservation;

let queryClient: QueryClient;
let restoreNotify: () => void;
let alert: jest.SpyInstance;

async function open(replies: Parameters<typeof payApi>[0] = {}) {
  const api = payApi({ get: [pendingReply()], ...replies });
  await renderScreen(<PayScreen id={ID} />, { language: 'es-DO', queryClient });
  await advance(0);
  await advance(0);
  return api;
}

const cancelButton = () => screen.getByRole('button', { name: C.noCharge });
const cancelPosts = (posts: () => { path: string }[]) => posts().filter((req) => req.path === CANCEL_PATH);
/** Presses "Cancelar reserva", then the native dialog's destructive button. */
async function cancelAndConfirm() {
  await fireEvent.press(cancelButton());
  await act(async () => void (alert.mock.calls.at(-1)![2] as AlertButton[])[1]!.onPress?.());
  await advance(0);
}
async function pay() {
  await fireEvent.press(screen.getByRole('button', { name: /^4242 4242 4242 4242/ }));
  await fireEvent.press(screen.getByRole('button', { name: /^Pagar/ }));
  await advance(0);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  restoreNotify = notifyQuerySynchronously();
  for (const fn of [mockRouter.push, mockRouter.replace, mockStack.dispatch]) fn.mockReset();
  useToastStore.setState({ current: null });
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(() => {
  jest.restoreAllMocks();
  restoreNotify();
  jest.useRealTimers();
});

describe('PayScreen cancel', () => {
  test('ready offers "Cancelar reserva" with "No se ha cobrado nada"', async () => {
    await open();
    expect(cancelButton()).toBeEnabled();
    expect(screen.getByText(C.noChargeHint)).toBeOnTheScreen();
  });

  test('it asks through Alert; Volver sends nothing, the destructive choice cancels, pops the pay stack and toasts', async () => {
    const { posts } = await open({ pay: [reply(200, successBody(cancelledReservation))] });
    await fireEvent.press(cancelButton());
    const [back, confirm] = alert.mock.calls[0]![2] as AlertButton[];
    expect(back).toMatchObject({ text: C.back, style: 'cancel' });
    expect(confirm).toMatchObject({ text: C.confirmNoCharge, style: 'destructive' });
    await act(async () => void back!.onPress?.());
    expect(cancelPosts(posts)).toHaveLength(0);

    await cancelAndConfirm();
    expect(cancelPosts(posts)).toHaveLength(1);
    expect(mockStack.dispatch).toHaveBeenCalledWith({ type: 'POP_TO_TOP' });
    expect(useToastStore.getState().current).toEqual({ id: 'cancelled', message: C.done.noCharge });
    expect(savedQr.remove).toHaveBeenCalledWith(ID, undefined);
  });

  test('it is disabled while a request is out, and never cancels', async () => {
    const { posts } = await open({ pay: [() => new Promise(() => undefined)] });
    await pay();
    expect(screen.getByRole('button', { name: C.noCharge })).toBeDisabled();
    expect(screen.getByText(C.inProgress)).toBeOnTheScreen();
    await fireEvent.press(cancelButton());
    expect(alert).not.toHaveBeenCalled();
    expect(cancelPosts(posts)).toHaveLength(0);
  });

  test('it is disabled while the payment is processing and while it is still processing', async () => {
    await open({ get: [reply(200, successBody(reservationPendingProcessingFixture))] });
    expect(cancelButton()).toBeDisabled();
    // The 202 poll never ends before the due time: still processing keeps it disabled.
    await advance(DUE - NOW);
    expect(screen.getByText(P.stillProcessingTitle)).toBeOnTheScreen();
    expect(cancelButton()).toBeDisabled();
  });

  test('it stays enabled after a decline and after a no-answer', async () => {
    await open({ pay: [reply(402, payDeclinedErrorFixture), offline] });
    await pay();
    expect(screen.getByText(P.declined.title)).toBeOnTheScreen();
    expect(cancelButton()).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', { name: /^Pagar/ }));
    await advance(0);
    expect(screen.getByRole('button', { name: P.retry })).toBeOnTheScreen();
    expect(cancelButton()).toBeEnabled();
  });

  test('it is hidden once the time has run out', async () => {
    jest.setSystemTime(DUE - 3000);
    await open();
    await advance(4000);
    expect(screen.getByText(P.expiredTitle)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: C.noCharge })).toBeNull();
  });

  test('a failed cancel stays with its reservation and a dismiss, and the step stays open', async () => {
    await open({ pay: [reply(409, errorBody('payment.in_progress'))] });
    await cancelAndConfirm();
    expect(screen.getByText(/No se pudo cancelar la reserva del .*A123456.*Hay un pago en proceso/)).toBeOnTheScreen();
    expect(mockStack.dispatch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: C.dismiss }));
    expect(screen.queryByText(/No se pudo cancelar/)).toBeNull();
  });

  test('a reservation that is no longer pending shows no cancel', async () => {
    await open({ get: [reply(200, successBody(reservationExpiredUnpaidFixture))] });
    expect(screen.queryByRole('button', { name: C.noCharge })).toBeNull();
  });

  test('a processing answer after a 202 keeps cancel off', async () => {
    await open({ pay: [reply(202, successBody(payPendingFixture))] });
    await pay();
    expect(cancelButton()).toBeDisabled();
  });
});
