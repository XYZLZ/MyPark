import {
  errorBody,
  payDeclinedErrorFixture,
  payPendingFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  successBody,
  validationBody,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

import esDO from '@/lib/i18n/locales/es-DO.json';
import { useToastStore } from '@/store/toast';
import { notifyQuerySynchronously } from '@/testing/query';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { reservationKeys } from '../keys';
import { saveConfirmedQr } from '../useProactiveQrSave';
import { PayScreen } from './PayScreen';
import { advance, DUE, NOW, offline, payApi } from './test-utils';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
// The pay screen's own Inicio stack: actions on it carry the screen as source, whatever tab is focused.
const mockStack = { dispatch: jest.fn() };
// The screen loses focus when the driver switches tab (the stack stays mounted): `blur` runs the focus effect and its cleanup.
const mockFocus: { effect: (() => void | (() => void)) | null } = { effect: null };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useNavigation: () => mockStack,
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocus.effect = effect;
  },
}));
const blur = () =>
  act(async () => {
    const cleanup = mockFocus.effect?.();
    if (typeof cleanup === 'function') cleanup();
  });
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('../useProactiveQrSave', () => ({ saveConfirmedQr: jest.fn(async () => undefined) }));

const P = esDO.pay;
const ID = reservationPendingFixture.id;
const DIGITS = '4242424242424242';
const pendingReply = () => reply(200, successBody(reservationPendingFixture));
const confirmed = () => reply(200, successBody(reservationConfirmedFixture));

let queryClient: QueryClient;
let restoreNotify: () => void;
let announce: jest.SpyInstance;

async function open(replies: Parameters<typeof payApi>[0] = {}) {
  const api = payApi({ get: [pendingReply()], ...replies });
  await renderScreen(<PayScreen id={ID} />, { language: 'es-DO', queryClient });
  await advance(0);
  await advance(0);
  return api;
}

const payButton = () => screen.getByRole('button', { name: /^Pagar/ });
const pickCard = (digits: string) => fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${digits}`) }));
async function pay() {
  await pickCard('4242 4242 4242 4242');
  await fireEvent.press(payButton());
  await advance(0);
}
const said = () => announce.mock.calls.map(([message]) => message as string);

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  restoreNotify = notifyQuerySynchronously();
  for (const fn of [mockRouter.push, mockRouter.replace, mockStack.dispatch]) fn.mockReset();
  jest.mocked(saveConfirmedQr).mockClear();
  useToastStore.setState({ current: null });
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(() => {
  announce.mockRestore();
  restoreNotify();
  jest.useRealTimers();
});

describe('PayScreen', () => {
  test('tapping a test card fills number, 12/30 and 123', async () => {
    await open();
    await pickCard('4242 4242 4242 4242');
    expect(screen.getByLabelText(P.card.number)).toHaveDisplayValue('4242 4242 4242 4242');
    expect(screen.getByLabelText(P.card.expiry)).toHaveDisplayValue('12/30');
    expect(screen.getByLabelText(P.card.cvc)).toHaveDisplayValue('123');
  });

  test('the card fields use the number pad and card autofill', async () => {
    await open();
    expect(screen.getByLabelText(P.card.number)).toHaveProp('keyboardType', 'number-pad');
    expect(screen.getByLabelText(P.card.number)).toHaveProp('autoComplete', 'cc-number');
    expect(screen.getByLabelText(P.card.expiry)).toHaveProp('textContentType', 'creditCardExpiration');
    expect(screen.getByLabelText(P.card.cvc)).toHaveProp('autoComplete', 'cc-csc');
  });

  test('double press sends one request', async () => {
    const { posts } = await open({ pay: [() => new Promise(() => undefined)] });
    await pickCard('4242 4242 4242 4242');
    // Both taps land on "Pagar" in the same frame, before validation resolves and the button turns busy.
    const button = payButton();
    // An activation (as TalkBack's double tap sends it) calls the Pressable's onPress synchronously, so both run in one act.
    const click = button.props.onClick as (event: object) => void;
    await act(async () => {
      click({ nativeEvent: {} });
      click({ nativeEvent: {} });
    });
    await advance(0);
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole('button', { name: P.submitting })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^4242 4242/ })).toBeNull();
  });

  test('leaving the screen clears the card, except while an attempt has no answer', async () => {
    const { keyOf } = await open({ pay: [reply(402, payDeclinedErrorFixture), offline, offline] });
    await pay();
    await blur();
    expect(screen.getByLabelText(P.card.number)).toHaveDisplayValue('');
    expect(screen.getByLabelText(P.card.cvc)).toHaveDisplayValue('');

    await pay();
    expect(screen.getByRole('button', { name: P.retry })).toBeOnTheScreen();
    await blur();
    // The retry key depends on the last attempt's card, so it stays until there is an answer (M3C-7).
    expect(screen.getByLabelText(P.card.number)).toHaveDisplayValue('4242 4242 4242 4242');
    await fireEvent.press(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(2)).toBe(keyOf(1));
  });

  test('an answer that lands while the screen is away clears the card', async () => {
    let answer: () => void = () => {};
    await open({ pay: [() => new Promise((resolve) => (answer = () => resolve(reply(402, payDeclinedErrorFixture))))] });
    await pay();
    await blur();
    expect(screen.getByLabelText(P.card.number)).toHaveDisplayValue('4242 4242 4242 4242');
    await act(async () => answer());
    await advance(0);
    expect(screen.getByLabelText(P.card.number)).toHaveDisplayValue('');
    expect(screen.getByLabelText(P.card.cvc)).toHaveDisplayValue('');
  });

  test('the CVC is masked', async () => {
    await open();
    expect(screen.getByLabelText(P.card.cvc)).toHaveProp('secureTextEntry', true);
    expect(screen.getByLabelText(P.card.number)).not.toHaveProp('secureTextEntry', true);
  });

  test('after a 200 the pay step pops its own stack, then goes to Mis reservas, and the countdown goes quiet', async () => {
    await open({ pay: [confirmed()] });
    await pay();
    expect(mockStack.dispatch).toHaveBeenCalledWith({ type: 'POP_TO_TOP' });
    expect(mockStack.dispatch.mock.invocationCallOrder[0]).toBeLessThan(mockRouter.replace.mock.invocationCallOrder[0]!);
    expect(mockRouter.replace).toHaveBeenCalledWith('/reservations');
    announce.mockClear();
    await advance(DUE - NOW + 1000);
    expect(said()).not.toContain(P.announce.min5);
    expect(said()).not.toContain(P.announce.min1);
    expect(said()).not.toContain(P.announce.zero);
  });

  test('a confirmation found while the driver is on another tab pops the pay step and leaves that tab alone', async () => {
    const { gets } = await open({ pay: [reply(202, successBody(payPendingFixture))], get: [pendingReply(), confirmed()] });
    await pay();
    await blur();
    await advance(2000);
    expect(gets().length).toBeGreaterThanOrEqual(2); // the poll found the confirmation (the invalidation may refetch once more)
    expect(mockStack.dispatch).toHaveBeenCalledWith({ type: 'POP_TO_TOP' });
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toEqual({ id: 'confirmed', message: '¡Reserva confirmada!' });
  });

  test('Reintentar sends the same key; a restored edit keeps it and a new card changes it', async () => {
    const { keyOf } = await open({ pay: [offline] });
    await pay();
    const number = screen.getByLabelText(P.card.number);
    await fireEvent.changeText(number, '4242 4242 4242 4243');
    await fireEvent.changeText(number, '4242 4242 4242 4242');
    await fireEvent.press(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(1)).toBe(keyOf(0));
    await pickCard('4000 0000 0000 0002');
    await fireEvent.press(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(2)).not.toBe(keyOf(1));
  });

  test('a 200 invalidates, saves the QR, toasts and goes to Mis reservas', async () => {
    await open({ pay: [confirmed()] });
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await pay();
    for (const queryKey of [['reservations'], ['reservation', ID], ['payments']]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
    expect(saveConfirmedQr).toHaveBeenCalledWith(expect.objectContaining({ id: ID, status: 'confirmed' }));
    expect(useToastStore.getState().current).toEqual({ id: 'confirmed', message: '¡Reserva confirmada!' });
    expect(mockRouter.replace).toHaveBeenCalledWith('/reservations');
  });

  test('a 402 shows the decline as an alert and announces it', async () => {
    await open({ pay: [reply(402, payDeclinedErrorFixture)] });
    await pay();
    expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(P.declined.title));
    expect(said()).toContain(P.declined.title);
    expect(payButton()).toBeEnabled();
  });

  test('a 422 on exp_month shows under the expiry field', async () => {
    await open({ pay: [reply(422, validationBody([{ field: 'exp_month', rule: 'card_expiry' }]))] });
    await pay();
    expect(screen.getByLabelText(`${P.card.expiry}, ${esDO.validation.card_expiry}`)).toBeOnTheScreen();
  });

  test('the card number is absent from the query and mutation caches after the attempt', async () => {
    await open({ pay: [reply(402, payDeclinedErrorFixture)] });
    await pay();
    const queries = queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]);
    const mutations = queryClient.getMutationCache().getAll().map((m) => m.state.variables);
    const cached = JSON.stringify([queries, mutations]);
    expect(cached).not.toContain(DIGITS);
    expect(cached).not.toContain('4242 4242');
  });

  test('the card number never reaches console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => {}));
    await open({ pay: [offline, reply(402, payDeclinedErrorFixture), confirmed()] });
    await pay();
    await fireEvent.press(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    await fireEvent.press(payButton());
    await advance(0);
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    spies.forEach((spy) => spy.mockRestore());
    expect(logged).not.toContain(DIGITS);
    expect(logged).not.toContain('4242 4242');
  });

  test('a reservation that is no longer pending on load goes to Mis reservas', async () => {
    await open({ get: [confirmed()] });
    expect(mockRouter.replace).toHaveBeenCalledWith('/reservations');
    expect(screen.queryByLabelText(P.card.number)).toBeNull();
  });

  test('a failed load shows the error and no form', async () => {
    await open({ get: [reply(404, errorBody('reservation.not_found'))] });
    expect(screen.getByRole('alert')).toHaveTextContent(esDO.errors.reservation.not_found);
    expect(screen.queryByLabelText(P.card.number)).toBeNull();
  });
});

describe('PayScreen countdown', () => {
  test('announces at start, 5 min, 1 min and 0, and the card is not a live region', async () => {
    await open();
    const timer = screen.getByRole('timer');
    expect(timer).not.toHaveProp('accessibilityLiveRegion');
    expect(timer).toHaveProp('accessibilityLabel', `${P.countdown.held}. Tiempo para pagar: 8 min 0 s`);
    expect(said()).toEqual(['Tienes 8 minutos para pagar.']);
    await advance(179_000);
    expect(said()).toHaveLength(1);
    await advance(1000);
    expect(said().at(-1)).toBe(P.announce.min5);
    await advance(240_000);
    expect(said().at(-1)).toBe(P.announce.min1);
    await advance(60_000);
    expect(said()).toContain(P.announce.zero);
  });

  test('the start notice says 1 minuto in the singular', async () => {
    jest.setSystemTime(DUE - 50_000);
    await open();
    expect(said()).toEqual(['Tienes 1 minuto para pagar.']);
  });

  test('no start notice with no time left', async () => {
    jest.setSystemTime(DUE);
    await open();
    expect(screen.getByRole('timer')).toHaveTextContent(/0:00/);
    expect(said().filter((message) => message.startsWith('Tienes'))).toEqual([]);
  });

  describe('countdown at zero: pending shows still processing, otherwise expired with Reservar de nuevo', () => {
    test('a pending payment shows still processing, never expired', async () => {
      jest.setSystemTime(DUE - 3000);
      await open({ get: [reply(200, successBody(reservationPendingProcessingFixture))] });
      await advance(4000);
      expect(screen.getByRole('button', { name: P.refresh })).toBeOnTheScreen();
      expect(screen.getByText(P.stillProcessingTitle)).toBeOnTheScreen();
      expect(screen.queryByText(P.expiredTitle)).toBeNull();
      expect(said()).not.toContain(P.announce.zero);
    });

    test('no payment shows expired, and Reservar de nuevo clears the stale pending reservation', async () => {
      jest.setSystemTime(DUE - 3000);
      queryClient.setQueryData(reservationKeys.active, { items: [reservationPendingFixture], page: { limit: 5, next_cursor: null } });
      await open();
      await advance(4000);
      expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(P.expiredTitle));
      expect(screen.queryByRole('button', { name: /^Pagar/ })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: P.reserveAgain }));
      // Step 1 must not find this reservation pending in the cache and bounce back here.
      expect(queryClient.getQueryData(reservationKeys.active)).toMatchObject({ items: [] });
      expect(mockRouter.replace).toHaveBeenCalledWith('/home/reserve');
    });
  });

  test('no answer at 0:00 shows no expired copy until the server answers', async () => {
    jest.setSystemTime(DUE - 3000);
    let answer: () => void = () => {};
    await open({
      pay: [offline],
      get: [pendingReply(), () => new Promise((resolve) => (answer = () => resolve(reply(200, successBody(reservationPendingProcessingFixture)))))],
    });
    await pay();
    await advance(3000);
    expect(screen.queryByText(P.expiredTitle)).toBeNull();
    expect(said()).not.toContain(P.announce.zero);
    await act(async () => answer());
    await advance(0);
    expect(screen.getByRole('button', { name: P.refresh })).toBeOnTheScreen();
  });
});
