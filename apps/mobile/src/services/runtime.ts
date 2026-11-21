import { QueryClient } from '@tanstack/react-query';

import { getApiBaseUrl } from '@/lib/env';
import { useAuthStore } from '@/store/auth';
import { useSettingsStore } from '@/store/settings';

import { connectivity } from './connectivity';
import { createHttpClient } from './httpClient';
import { savedQr } from './savedQr';
import { createAuthAdapter, createSessionService } from './session';
import { tokenStorage } from './tokenStorage';

/** App-wide singletons. Tests inject their own through `createSessionService` and `createHttpClient`. */
export const http = createHttpClient(getApiBaseUrl(), undefined, { connectivity });
export const queryClient = new QueryClient();

export const session = createSessionService({
  http,
  storage: tokenStorage,
  store: useAuthStore,
  queryClient,
  savedQr,
  // The account's language wins after login and restore; the choice is kept for the next start.
  onUserLocale: (locale) => useSettingsStore.getState().setLanguage(locale),
});

http.setAuthAdapter(createAuthAdapter(session, useAuthStore));
