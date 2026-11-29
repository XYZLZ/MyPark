import {
  availabilityClosedFixture,
  listBody,
  reservationAssigningFixture,
  reservationConfirmedFixture,
  availabilityFullFixture,
  availabilityReducedFixture,
  heartbeatFixture,
  lotFixture,
  spacesDeltaFixture,
  spacesFixture,
  spacesFullEventFixture,
  tariffFixture,
} from '@mypark/contracts/fixtures';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { resetLiveLotsForTests } from '@/features/lot/live/manager';
import { FakeEventSource } from '@/testing/event-source';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { notifyQuerySynchronously } from '@/testing/query';
import { renderWithProviders } from '@/testing/render';
import { LotLive } from './LotLive';
import type { LotSnapshot } from './server';

const ORIGIN = 'http://api.test';
const NOW = Date.parse('2026-11-15T14:50:00Z');

let restoreNotify: () => void;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal('EventSource', FakeEventSource);
  restoreNotify = notifyQuerySynchronously();
});

afterEach(() => {
  // Unmount before the reset (setup.ts cleans up later, as afterEach hooks run in reverse).
  cleanup();
  resetLiveLotsForTests();
  FakeEventSource.instances = [];
  restoreNotify();
  vi.useRealTimers();
});

const snapshot = (availability = availabilityReducedFixture): LotSnapshot => ({
  lot: lotFixture,
  availability,
  spaces: spacesFixture,
  tariff: tariffFixture,
  fetchedAt: NOW,
});

function renderHome(availability = availabilityReducedFixture, apiOrigin: string | null = ORIGIN) {
  return renderWithProviders(
    <LotLive variant="home" lotId={lotFixture.id} apiOrigin={apiOrigin} snapshot={snapshot(availability)} />,
    { locale: 'es-DO' },
  );
}

const newer = (available: number, version: number, afterMs: number): LotSnapshot => ({
  ...snapshot({ ...availabilityReducedFixture, available, version }),
  fetchedAt: NOW + afterMs,
});
const homeProps = (apiOrigin: string | null, snap: LotSnapshot) => (
  <LotLive variant="home" lotId={lotFixture.id} apiOrigin={apiOrigin} snapshot={snap} />
);

/** The value in a stat tile, found through its label (the legend repeats some labels). */
const tile = (label: string) => within(screen.getAllByText(label).find((el) => el.tagName === 'DT')!.closest('div')!);

describe('LotLive map readiness', () => {
  const updating = () => screen.queryByText('Actualizando el mapa…');

  test('no dim while connecting or when no stream is available', () => {
    renderHome();
    expect(FakeEventSource.latest()).toBeDefined();
    expect(updating()).toBeNull();
    cleanup();
    renderHome(availabilityReducedFixture, null);
    expect(updating()).toBeNull();
  });

  test('dims with Actualizando el mapa… when live or stale without a full spaces frame, and clears on it', () => {
    stubFetch(jsonResponse(500, { error: { code: 'internal.unexpected', message: 'x', details: {} }, meta: { request_id: 'r' } }));
    renderHome();
    act(() => {
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('availability', { ...availabilityReducedFixture, version: 121 }, 121);
    });
    expect(updating()).toBeInTheDocument();

    act(() => {
      FakeEventSource.latest().emit('heartbeat', heartbeatFixture);
      FakeEventSource.latest().fail(0);
    });
    expect(screen.getByText('Reconectando…')).toBeInTheDocument();
    expect(updating()).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3_000);
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('availability', { ...availabilityReducedFixture, version: 122 }, 122);
    });
    expect(updating()).toBeInTheDocument();

    act(() => {
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });
    expect(updating()).toBeNull();
  });
});

describe('LotLive home layout', () => {
  test('the reservation card sits under the tiles in the live column, and the upcoming line shows', () => {
    const upcoming = { ...snapshot(), availability: { ...snapshot().availability, upcoming_reservations_2h: 3 } };
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={upcoming} reservationCard={<p data-slot="card">card</p>} />,
      { locale: 'es-DO' },
    );
    const live = container.querySelector('[data-slot="live"]')!;
    expect(live.querySelector('[data-slot="tiles"]')!.compareDocumentPosition(live.querySelector('[data-slot="card"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('3 reservas llegan en las próximas 2 h')).toBeInTheDocument();
  });


  test('DOM order is tiles, actions, map, info and rates; the lg classes place the columns', () => {
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} actions={<div data-slot="actions"><button type="button">Acciones</button></div>} />,
      { locale: 'es-DO' },
    );
    const slot = (name: string) => container.querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
    const order = ['tiles', 'actions', 'map', 'info'].map(slot);
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(slot('live').className).toContain('lg:col-start-2 lg:row-start-1');
    expect(slot('live')).toContainElement(slot('tiles'));
    expect(slot('map').className).toContain('lg:col-start-1 lg:row-start-3');
    expect(slot('info').className).toContain('lg:col-start-2 lg:row-span-2 lg:row-start-2');
    expect(slot('map')).toContainElement(screen.getByRole('region', { name: 'Mapa del parqueo, desplazable' }));
  });
});

describe('LotLive home', () => {
  test('a full frame keeps the selected level, and one that retires it falls back to the first', () => {
    const { container } = renderHome();
    act(() => {
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });
    fireEvent.click(screen.getByRole('tab', { name: /^Nivel 2/ }));
    expect(container.querySelector('[data-code="E100"]')).not.toBeNull();

    act(() => {
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });
    expect(screen.getByRole('tab', { name: /^Nivel 2/ })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('[data-code="E100"]')).not.toBeNull();

    act(() => {
      FakeEventSource.latest().emit('spaces', {
        full: true,
        levels: spacesFixture.levels.filter((level) => level.code !== 'N2'),
        spaces: spacesFixture.spaces.filter((space) => space.level !== 'N2'),
      });
    });
    expect(screen.queryByRole('tab', { name: /^Nivel 2/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /^Nivel 1/ })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('[data-code="E001"]')).not.toBeNull();
  });

  test('initialLevel preselects a level', () => {
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} initialLevel="N3" />,
      { locale: 'es-DO' },
    );
    expect(screen.getByRole('tab', { name: /^Nivel 3/ })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('[data-code="E141"]')).not.toBeNull();
  });

  test('?level=N2&space=E087 opens Nivel 2 and highlights E087', () => {
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} initialLevel="N2" highlight="E087" />,
      { locale: 'es-DO' },
    );
    expect(screen.getByRole('tab', { name: /^Nivel 2/ })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('[data-code="E087"]')).toHaveAttribute('data-yours');
    // A param-only highlight is a plain ring: no "Tu espacio" legend entry for a visitor.
    expect(screen.queryByText('Tu espacio')).toBeNull();
    expect(document.getElementById('lot-map')).not.toBeNull();
  });

  test('signed-in driver with an assigned space sees it highlighted without params', async () => {
    stubFetch(jsonResponse(200, listBody([reservationConfirmedFixture], 5)));
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} signedIn />,
      { locale: 'es-DO' },
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(screen.getByRole('tab', { name: /^Nivel 2/ })).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('[data-code="E087"]')).toHaveAttribute('data-yours');
  });

  test('a driver still assigning highlights nothing', async () => {
    stubFetch(jsonResponse(200, listBody([reservationAssigningFixture], 5)));
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} signedIn />,
      { locale: 'es-DO' },
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(container.querySelector('[data-yours]')).toBeNull();
  });

  test('a highlight that is not in the map is ignored', () => {
    const { container } = renderWithProviders(
      <LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} highlight="ZZZ" />,
      { locale: 'es-DO' },
    );
    expect(container.querySelector('[data-yours]')).toBeNull();
    expect(screen.queryByText('Tu espacio')).toBeNull();
  });

  test('frame to screen: a spaces delta changes the cell state without a timer (M2B-42)', () => {
    const { container } = renderHome();
    act(() => {
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });
    fireEvent.click(screen.getByRole('tab', { name: /^Nivel 2/ }));
    const timers = vi.getTimerCount();
    expect(container.querySelector<HTMLElement>('[data-code="E100"]')!.dataset.state).not.toBe('occupied');

    act(() => {
      FakeEventSource.latest().emit('spaces', spacesDeltaFixture);
    });

    expect(container.querySelector<HTMLElement>('[data-code="E100"]')!.dataset.state).toBe('occupied');
    expect(vi.getTimerCount()).toBe(timers);
    expect(screen.getByText('Sensores — libres: 69, ocupados: 1, fuera de servicio: 0.')).toBeInTheDocument();
  });

  test('frame to screen: a pushed availability frame updates the count without a timer (M2B-42)', () => {
    renderHome();
    expect(tile('Disponibles').getByText('211')).toBeInTheDocument();
    expect(screen.getByText('Conectando…')).toBeInTheDocument();
    const timers = vi.getTimerCount();

    act(() => {
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('availability', { ...availabilityReducedFixture, version: 121, available: 210 }, 121);
    });

    // No timer was advanced. The one new timer is the Announcer's re-check at its `dueAt` (the count changed inside its 30 s window).
    expect(tile('Disponibles').getByText('210')).toBeInTheDocument();
    expect(screen.getByText(/En tiempo real/)).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(timers + 1);
  });

  test('stale keeps the last values and shows the frame time', () => {
    stubFetch(jsonResponse(500, { error: { code: 'internal.unexpected', message: 'x', details: {} }, meta: { request_id: 'r' } }));
    renderHome();

    act(() => {
      FakeEventSource.latest().open();
      vi.setSystemTime(Date.parse('2026-11-15T14:52:00Z'));
      FakeEventSource.latest().emit('heartbeat', heartbeatFixture);
    });
    act(() => {
      FakeEventSource.latest().fail(0);
    });

    expect(tile('Disponibles').getByText('211')).toBeInTheDocument();
    expect(screen.getByText('Desactualizado — última actualización 10:52 a. m.')).toBeInTheDocument();
    expect(screen.getByText('Reconectando…')).toBeInTheDocument();
  });

  test('a null apiOrigin shows the snapshot and Live updates unavailable', () => {
    renderHome(availabilityReducedFixture, null);

    expect(tile('Disponibles').getByText('211')).toBeInTheDocument();
    expect(screen.getByText('Actualizaciones en vivo no disponibles · datos de las 10:50 a. m.')).toBeInTheDocument();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  test('closed replaces the number with Cerrado', () => {
    renderHome(availabilityClosedFixture);

    expect(screen.queryByText('211')).not.toBeInTheDocument();
    expect(tile('Disponibles').getByText('Cerrado')).toBeInTheDocument();
    expect(screen.getAllByText('Cerrado').length).toBeGreaterThanOrEqual(2); // the tile and the pill
  });

  test('full shows Lleno and 0 of 277', () => {
    renderHome(availabilityFullFixture);

    expect(screen.getByText('Lleno')).toBeInTheDocument();
    expect(tile('Disponibles').getByText('0')).toBeInTheDocument();
    expect(tile('Disponibles').getByText('de 277 espacios')).toBeInTheDocument();
  });

  test('reduced capacity shows 3 Fuera de servicio and 280 total', () => {
    renderHome();

    expect(tile('Fuera de servicio').getByText('3')).toBeInTheDocument();
    expect(tile('Espacios totales').getByText('280')).toBeInTheDocument();
    expect(tile('Ocupados').getByText('66')).toBeInTheDocument();
  });

  test('the announcer says a status change at once and a count change at most every 30 s', () => {
    renderHome();
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    act(() => {
      FakeEventSource.latest().open();
      FakeEventSource.latest().emit('availability', { ...availabilityFullFixture, version: 121 }, 121);
    });
    expect(region).toHaveTextContent('El parqueo está lleno.');

    act(() => {
      vi.advanceTimersByTime(5_000);
      FakeEventSource.latest().emit('availability', { ...availabilityFullFixture, version: 122, available: 4, status: 'open' }, 122);
    });
    // The status is said at once; the count of 4 waits for the 30 s window.
    expect(region).toHaveTextContent('El parqueo está abierto.');
    expect(region).not.toHaveTextContent('Espacios disponibles');

    act(() => {
      vi.advanceTimersByTime(25_000);
    });
    expect(region).toHaveTextContent('Espacios disponibles: 4 de 277.');
  });

  test('the count is plain text and the live region is the only status element', () => {
    renderHome();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'Disponibilidad' })).toBeInTheDocument();
  });

  describe('a newer server snapshot (client-side navigation or router.refresh)', () => {
    test('replaces the cached figures and the time label with the new snapshot', () => {
      const { rerender } = renderWithProviders(homeProps(null, snapshot()), { locale: 'es-DO' });
      expect(tile('Disponibles').getByText('211')).toBeInTheDocument();

      rerender(homeProps(null, newer(150, 130, 120_000)));

      expect(tile('Disponibles').getByText('150')).toBeInTheDocument();
      expect(screen.getByText('Actualizaciones en vivo no disponibles · datos de las 10:52 a. m.')).toBeInTheDocument();
    });

    test('ignores an older snapshot', () => {
      const { rerender } = renderWithProviders(homeProps(null, newer(150, 130, 120_000)), { locale: 'es-DO' });

      rerender(homeProps(null, snapshot()));

      expect(tile('Disponibles').getByText('150')).toBeInTheDocument();
    });

    test('keeps the stream version guard: a snapshot with an older version never replaces a newer frame', () => {
      const { rerender } = renderWithProviders(homeProps(ORIGIN, snapshot()), { locale: 'es-DO' });
      act(() => {
        FakeEventSource.latest().open();
        FakeEventSource.latest().emit('availability', { ...availabilityReducedFixture, version: 140, available: 90 }, 140);
      });
      expect(tile('Disponibles').getByText('90')).toBeInTheDocument();

      rerender(homeProps(ORIGIN, newer(150, 130, 120_000)));

      expect(tile('Disponibles').getByText('90')).toBeInTheDocument();
    });
  });
});

describe('LotLive map arrival and own space', () => {
  const home = (props: Partial<Parameters<typeof LotLive>[0]> = {}) =>
    renderWithProviders(<LotLive variant="home" lotId={lotFixture.id} apiOrigin={ORIGIN} snapshot={snapshot()} {...props} />, { locale: 'es-DO' });

  test('arriving with #lot-map scrolls the map into view once on mount, without moving focus', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    window.location.hash = '#lot-map';
    const before = document.activeElement;
    home();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(document.getElementById('lot-map'));
    expect(document.activeElement).toBe(before);
    window.location.hash = '';
  });

  test('without the hash nothing scrolls', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    window.location.hash = '';
    home();
    expect(scroll).not.toHaveBeenCalled();
  });

  test('a signed-out visitor makes no fetch', async () => {
    const mock = stubFetch(jsonResponse(200, listBody([reservationConfirmedFixture], 5)));
    home();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(mock).not.toHaveBeenCalled();
  });

  test('?level=N9&space=E087 opens the level of the space', () => {
    home({ initialLevel: 'N9', highlight: 'E087' });
    expect(screen.getByRole('tab', { name: /^Nivel 2/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('the Tu espacio legend entry follows the selected level', async () => {
    stubFetch(jsonResponse(200, listBody([reservationConfirmedFixture], 5)));
    home({ signedIn: true });
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(screen.getByText('Tu espacio')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /^Nivel 1/ }));
    expect(screen.queryByText('Tu espacio')).toBeNull();
    expect(screen.queryByText(/^Tu espacio:/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Nivel 2/ }));
    expect(screen.getByText('Tu espacio')).toBeInTheDocument();
    // A signed-out visitor gets a plain highlight: the text line names only an assigned space.
    expect(screen.queryByText('Tu espacio: E087')).toBeNull();
  });

  test('the assigned space wins over a stale ?space= (the link said E088, the driver now holds E087)', async () => {
    stubFetch(jsonResponse(200, listBody([reservationConfirmedFixture], 5)));
    const { container } = home({ signedIn: true, initialLevel: 'N2', highlight: 'E088' });
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(container.querySelector('[data-code="E087"]')).toHaveAttribute('data-yours');
    expect(container.querySelector('[data-code="E088"]')).not.toHaveAttribute('data-yours');
    expect(screen.getByText('Tu espacio: E087')).toBeInTheDocument();
    expect(screen.queryByText('Tu espacio: E088')).toBeNull();
  });
});
