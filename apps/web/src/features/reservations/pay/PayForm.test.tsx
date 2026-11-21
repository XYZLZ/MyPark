import { reservationSchema } from '@mypark/contracts';
import {
  errorBody,
  payDeclinedErrorFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  successBody,
  validationBody,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen } from '@testing-library/react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import esDO from '@/i18n/messages/es-DO.json';
import { jsonResponse } from '@/testing/fetch';
import { router } from '@/testing/navigation';
import { notifyQuerySynchronously } from '@/testing/query';
import { renderWithProviders } from '@/testing/render';
import { PayForm } from './PayForm';
import { advance, DUE, NOW, offline, payApi } from './test-utils';

const P = esDO.pay;
const confirmed = () => jsonResponse(200, successBody(reservationConfirmedFixture));

const probe: { client?: QueryClient } = {};
function Probe() {
  const queryClient = useQueryClient();
  useEffect(() => {
    probe.client = queryClient;
  }, [queryClient]);
  return null;
}

async function open(replies: Parameters<typeof payApi>[0] = {}) {
  const api = payApi({ get: [jsonResponse(200, successBody(reservationPendingFixture))], ...replies });
  renderWithProviders(
    <>
      <Probe />
      <PayForm id={reservationPendingFixture.id} />
    </>,
  );
  await advance(0);
  await advance(0);
  return api;
}

/** A revisit: the pending reservation is already cached before the page mounts. */
async function openWithCache(replies: Parameters<typeof payApi>[0], beforeAnswer = () => {}) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const reply = replies.get![0] as Response;
  payApi({ get: [() => gate.then(() => reply.clone())] });
  const view = renderWithProviders(<Probe />);
  probe.client!.setQueryData(['reservation', reservationPendingFixture.id], reservationSchema.parse(reservationPendingFixture));
  view.rerender(
    <>
      <Probe />
      <PayForm id={reservationPendingFixture.id} />
    </>,
  );
  await advance(0);
  beforeAnswer();
  release();
  await advance(0);
  await advance(0);
}

const payButton = () => screen.getByRole('button', { name: /^Pagar/ });
const pickCard = (digits: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(digits) }));
async function pay() {
  pickCard('4242 4242 4242 4242');
  fireEvent.click(payButton());
  await advance(0);
}
const announcer = () => document.querySelector('[aria-live="polite"]');

let restore: () => void;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  restore = notifyQuerySynchronously();
});
afterEach(() => {
  restore();
  vi.useRealTimers();
});

describe('PayForm', () => {
  test('tapping a test card fills number, 12/30 and 123', async () => {
    await open();
    pickCard('4242 4242 4242 4242');
    expect(screen.getByLabelText(P.card.number)).toHaveValue('4242 4242 4242 4242');
    expect(screen.getByLabelText(P.card.expiry)).toHaveValue('12/30');
    expect(screen.getByLabelText(P.card.cvc)).toHaveValue('123');
  });

  test('double click sends one request', async () => {
    const { posts } = await open({ pay: [() => new Promise<Response>(() => {})] });
    pickCard('4242 4242 4242 4242');
    fireEvent.click(payButton());
    fireEvent.click(payButton());
    await advance(0);
    expect(posts()).toHaveLength(1);
  });

  test('Reintentar after a network failure sends the same key; a card change sends a new one', async () => {
    const { keyOf } = await open({ pay: [offline, offline, offline] });
    await pay();
    fireEvent.click(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(1)).toBe(keyOf(0));
    pickCard('4000 0000 0000 0002');
    fireEvent.click(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(2)).not.toBe(keyOf(1));
  });

  test('editing a card field and restoring it keeps the retry key', async () => {
    const { keyOf } = await open({ pay: [offline, offline] });
    await pay();
    const number = screen.getByLabelText(P.card.number);
    fireEvent.change(number, { target: { value: '4242 4242 4242 4243' } });
    fireEvent.change(number, { target: { value: '4242 4242 4242 4242' } });
    fireEvent.click(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  test('a 200 confirms, toasts and goes to Mis reservas', async () => {
    await open({ pay: [confirmed()] });
    const invalidate = vi.spyOn(probe.client!, 'invalidateQueries');
    await pay();
    expect(router.replace).toHaveBeenCalledWith('/reservations');
    expect(screen.getByText('¡Reserva confirmada!')).toBeInTheDocument();
    for (const queryKey of [['reservations'], ['reservation', reservationPendingFixture.id], ['payments']]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
  });

  test('the test cards are hidden while paying, and re-picking the same card keeps the retry key', async () => {
    let fail: () => void = () => {};
    const { keyOf } = await open({ pay: [() => new Promise<Response>((_, reject) => (fail = () => reject(new TypeError('offline')))), offline] });
    await pay();
    expect(screen.queryByRole('button', { name: /4242 4242/ })).not.toBeInTheDocument();
    act(() => fail());
    await advance(0);
    pickCard('4242 4242 4242 4242');
    fireEvent.click(screen.getByRole('button', { name: P.retry }));
    await advance(0);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  test('the card number is absent from the query cache, mutation cache and localStorage after the attempt', async () => {
    await open({ pay: [jsonResponse(402, payDeclinedErrorFixture)] });
    await pay();
    expect(document.activeElement).toHaveTextContent(P.declined.title);
    const queries = probe.client!.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]);
    const mutations = probe.client!.getMutationCache().getAll().map((m) => m.state.variables);
    const stored = JSON.stringify([queries, mutations, { ...localStorage }, { ...sessionStorage }]);
    expect(stored).not.toContain('4242424242424242');
    expect(stored).not.toContain('4242 4242');
  });

  test('a 429 shows Espera {n} min', async () => {
    await open({ pay: [jsonResponse(429, errorBody('rate_limit.exceeded'), { 'Retry-After': '90' })] });
    await pay();
    expect(screen.getByRole('alert')).toHaveTextContent('Espera 2 min');
  });

  test('a 422 on exp_month shows under the expiry field', async () => {
    await open({ pay: [jsonResponse(422, validationBody([{ field: 'exp_month', rule: 'card_expiry' }]))] });
    await pay();
    expect(screen.getByLabelText(P.card.expiry)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(esDO.validation.card_expiry)).toBeInTheDocument();
  });

  test('a reservation that is no longer pending on load goes to Mis reservas', async () => {
    await open({ get: [confirmed()] });
    expect(router.replace).toHaveBeenCalledWith('/reservations');
    expect(screen.queryByLabelText(P.card.number)).not.toBeInTheDocument();
  });

  test('a cached pending reservation shows no form until the fresh answer, and none when it says otherwise', async () => {
    await openWithCache({ get: [confirmed()] }, () => expect(screen.queryByLabelText(P.card.number)).not.toBeInTheDocument());
    expect(router.replace).toHaveBeenCalledWith('/reservations');
    expect(screen.queryByLabelText(P.card.number)).not.toBeInTheDocument();
  });

  test('a failed load shows the error, even with a cached pending reservation', async () => {
    await openWithCache({ get: [jsonResponse(404, errorBody('reservation.not_found'))] });
    expect(screen.getByRole('alert')).toHaveTextContent(esDO.errors.reservation.not_found);
    expect(screen.queryByLabelText(P.card.number)).not.toBeInTheDocument();
  });

  test('a failed load with nothing cached shows the error', async () => {
    await open({ get: [jsonResponse(404, errorBody('reservation.not_found'))] });
    expect(screen.getByRole('alert')).toHaveTextContent(esDO.errors.reservation.not_found);
  });
});

describe('PayForm countdown', () => {
  test('the countdown is not a live region and announces at 5 min, 1 min and 0', async () => {
    await open();
    expect(screen.getByRole('timer')).toHaveAttribute('aria-live', 'off');
    expect(announcer()).toHaveTextContent('Tienes 8 minutos para pagar.');
    await advance(179_000);
    expect(announcer()).toHaveTextContent('Tienes 8 minutos para pagar.');
    await advance(1000);
    expect(announcer()).toHaveTextContent(P.announce.min5);
    await advance(240_000);
    expect(announcer()).toHaveTextContent(P.announce.min1);
    await advance(60_000);
    expect(announcer()).toHaveTextContent(P.announce.zero);
  });

  test('countdown at zero with a pending payment shows Seguimos procesando tu pago', async () => {
    vi.setSystemTime(DUE - 3000);
    await open({ get: [jsonResponse(200, successBody(reservationPendingProcessingFixture))] });
    await advance(4000);
    expect(screen.getByRole('button', { name: P.refresh }).closest('[role="status"]')).toHaveTextContent(P.stillProcessingTitle);
    expect(announcer()).toHaveTextContent(P.stillProcessingTitle);
    expect(document.body).not.toHaveTextContent('Se acabó el tiempo');
  });

  test('no answer at 0:00 shows no expired copy until the server answers', async () => {
    vi.setSystemTime(DUE - 3000);
    let answer: () => void = () => {};
    const late = jsonResponse(200, successBody(reservationPendingProcessingFixture));
    await open({
      pay: [offline],
      get: [jsonResponse(200, successBody(reservationPendingFixture)), () => new Promise<Response>((resolve) => (answer = () => resolve(late)))],
    });
    await pay();
    await advance(3000);
    expect(document.body).not.toHaveTextContent('Se acabó el tiempo');
    expect(announcer()).not.toHaveTextContent(P.announce.zero);
    act(() => answer());
    await advance(0);
    expect(screen.getByRole('button', { name: P.refresh })).toBeInTheDocument();
  });

  test('no answer at 0:00 and a failed check never says the time is over', async () => {
    vi.setSystemTime(DUE - 3000);
    await open({ pay: [offline], get: [jsonResponse(200, successBody(reservationPendingFixture)), offline] });
    await pay();
    await advance(3000);
    expect(document.body).not.toHaveTextContent('Liberamos el espacio');
    expect(announcer()).not.toHaveTextContent(P.announce.zero);
    expect(screen.getByRole('button', { name: P.refresh })).toBeInTheDocument();
  });

  test('the start notice says 1 minuto in the singular', async () => {
    vi.setSystemTime(DUE - 50_000);
    await open();
    expect(announcer()).toHaveTextContent('Tienes 1 minuto para pagar.');
  });

  test('no start notice with no time left', async () => {
    vi.setSystemTime(DUE);
    await open();
    expect(announcer()).toBeEmptyDOMElement();
  });

  test('countdown at zero with no payment shows Se acabó el tiempo para pagar and Reservar de nuevo', async () => {
    vi.setSystemTime(DUE - 3000);
    await open();
    await advance(4000);
    expect(screen.getByRole('alert')).toHaveTextContent(P.expiredTitle);
    expect(screen.getByRole('link', { name: P.reserveAgain })).toHaveAttribute('href', '/es-DO/reservations/new');
    expect(screen.queryByRole('button', { name: /^Pagar/ })).not.toBeInTheDocument();
  });
});
