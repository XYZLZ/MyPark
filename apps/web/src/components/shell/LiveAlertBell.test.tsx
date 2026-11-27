import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { resetAdminLiveForTests } from '@/features/admin/live/useAdminLive';
import { FakeEventSource } from '@/testing/event-source';
import { renderWithProviders } from '@/testing/render';
import { LiveAlertBell } from './LiveAlertBell';

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  resetAdminLiveForTests();
  FakeEventSource.instances = [];
});

describe('LiveAlertBell', () => {
  test('unknown until the stream sends the open alert count, then shows it', () => {
    renderWithProviders(<LiveAlertBell />);
    expect(screen.getByRole('link', { name: 'Alertas' })).toBeInTheDocument();

    act(() => {
      FakeEventSource.latest().emit('alerts', { open_count: 3, latest: null });
    });
    expect(screen.getByRole('link', { name: 'Alertas abiertas: 3' })).toBeInTheDocument();
  });
});
