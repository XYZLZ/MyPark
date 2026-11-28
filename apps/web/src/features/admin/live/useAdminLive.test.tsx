import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FakeEventSource } from '@/testing/event-source';
import { resetAdminLiveForTests, useAdminLive } from './useAdminLive';

vi.mock('../api', () => ({ getDashboard: vi.fn(async () => new Promise(() => {})) }));

function Reader({ id }: { id: string }) {
  const { openAlerts, status } = useAdminLive();
  return <p data-testid={id}>{`${status}:${openAlerts ?? '-'}`}</p>;
}

const wrap = (children: ReactNode, client: QueryClient) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  resetAdminLiveForTests();
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useAdminLive', () => {
  test('two hooks share one EventSource and both see a frame', () => {
    render(wrap(<><Reader id="a" /><Reader id="b" /></>, new QueryClient()));
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(screen.getByTestId('a').textContent).toBe('connecting:-');

    act(() => {
      FakeEventSource.latest().emit('alerts', { open_count: 4, latest: null });
    });
    expect(screen.getByTestId('a').textContent).toBe('live:4');
    expect(screen.getByTestId('b').textContent).toBe('live:4');
  });

  test('closes the stream shortly after the last hook unmounts', () => {
    const { unmount } = render(wrap(<Reader id="a" />, new QueryClient()));
    unmount();
    expect(FakeEventSource.latest().closed).toBe(false);
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(FakeEventSource.latest().closed).toBe(true);
  });

  test('a remount within the idle window keeps the same connection', () => {
    const client = new QueryClient();
    render(wrap(<Reader id="a" />, client)).unmount();
    render(wrap(<Reader id="a" />, client));
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.latest().closed).toBe(false);
  });
});

describe('useAdminLive layout', () => {
  test('groups the spaces by level and block, memoized between renders', async () => {
    const { spacesFullEventFixture } = await import('@mypark/contracts/fixtures');
    const seen: unknown[] = [];
    function Layout() {
      const { layout } = useAdminLive();
      seen.push(layout);
      return <p data-testid="layout">{layout.map((level) => `${level.code}:${level.counts.total}`).join(',')}</p>;
    }
    render(wrap(<Layout />, new QueryClient()));
    expect(screen.getByTestId('layout').textContent).toBe('');
    act(() => {
      FakeEventSource.latest().emit('spaces', spacesFullEventFixture);
    });
    expect(screen.getByTestId('layout').textContent).toBe('N1:70,N2:70,N3:70,N4:70');
    const grouped = seen.at(-1);
    act(() => {
      FakeEventSource.latest().emit('alerts', { open_count: 1, latest: null });
    });
    expect(seen.at(-1)).toBe(grouped);
  });
});
