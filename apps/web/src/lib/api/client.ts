import { ApiError, IDEMPOTENCY_KEY_PATTERN, parseNoContent } from '@mypark/contracts';
import { hardNavigate } from '@/lib/browser/navigate';
import { resolveLocale } from '@/i18n/routing';

const CSRF_COOKIE = 'mp_csrf';

type ApiInit = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** A request body sent verbatim (for numbers JSON.stringify would round). Cannot be combined with `body`. */
  bodyText?: string;
  /** Aborts the request, for example the signal TanStack Query passes to a query function. */
  signal?: AbortSignal;
  /** Sent as `Idempotency-Key`. A key that does not match IDEMPOTENCY_KEY_PATTERN throws before any request. */
  idempotencyKey?: string;
  /** Aborts the request after this many milliseconds with `client.timeout`. Combined with `signal`. */
  timeoutMs?: number;
};

/** A signal that aborts when either input does. `AbortSignal.any` when the runtime has it, else a manual controller. */
function combineSignals(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  if (a === undefined) return b;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (a.aborted || b.aborted) abort();
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

/** The CSRF token the BFF set for this browser, or an empty string. It is readable by script on purpose (spec 5.4). */
export function readCsrfToken(): string {
  for (const part of document.cookie.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === CSRF_COOKIE) {
      try {
        return decodeURIComponent(value.join('='));
      } catch {
        return '';
      }
    }
  }
  return '';
}

/** For 204 responses: `apiFetch('/api/v1/auth/verify', parseNoContentBody, { method: 'POST', body })`. */
export function parseNoContentBody(body: unknown, status?: number): void {
  parseNoContent(body, status ?? 0);
}

function withRetryAfter(error: unknown, response: Response): unknown {
  const header = response.headers.get('Retry-After');
  if (!(error instanceof ApiError) || header === null) return error;
  return new ApiError({
    code: error.code,
    message: error.message,
    details: { ...error.details, retry_after_header: header },
    requestId: error.requestId,
    status: error.status,
  });
}

/**
 * The only way the browser calls the app's own `/api` routes (the BFF, spec 5.1).
 * `path` includes the prefix, e.g. `/api/v1/vehicles` or `/api/auth/login`.
 * Failures arrive as an ApiError: `client.network` when the request never got an
 * answer, `internal.unexpected` for a body that is not an envelope, otherwise the
 * server's code. `ApiError.message` is never meant for display.
 */
export async function apiFetch<T>(
  path: string,
  parse: (body: unknown, status?: number, text?: string, headers?: Headers) => T,
  init: ApiInit = {},
): Promise<T> {
  const { method = 'GET', body, bodyText, signal, idempotencyKey, timeoutMs } = init;
  if (body !== undefined && bodyText !== undefined) throw new Error('apiFetch: body and bodyText are mutually exclusive');
  const headers = new Headers({ Accept: 'application/json' });
  if (body !== undefined || bodyText !== undefined) headers.set('Content-Type', 'application/json');
  if (method !== 'GET') headers.set('X-CSRF-Token', readCsrfToken());
  if (idempotencyKey !== undefined) {
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) throw new Error('apiFetch: bad idempotency key');
    headers.set('Idempotency-Key', idempotencyKey);
  }

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let effectiveSignal = signal;
  if (timeoutMs !== undefined) {
    const timeoutController = new AbortController();
    timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, timeoutMs);
    effectiveSignal = combineSignals(signal, timeoutController.signal);
  }
  const timeoutError = () => new ApiError({ code: 'client.timeout', message: 'request timed out' });

  let response: Response;
  let parsed: unknown;
  let text = '';
  try {
    try {
      response = await fetch(path, {
        method,
        headers,
        body: bodyText ?? (body === undefined ? undefined : JSON.stringify(body)),
        credentials: 'same-origin',
        signal: effectiveSignal,
        cache: 'no-store',
      });
    } catch {
      throw timedOut ? timeoutError() : new ApiError({ code: 'client.network', message: 'network failure' });
    }

    try {
      text = await response.text();
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      if (timedOut) throw timeoutError();
      parsed = undefined;
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  try {
    return parse(parsed, response.status, text, response.headers);
  } catch (error) {
    throw withRetryAfter(error, response);
  }
}

/** The codes that mean the session is gone. `auth.invalid_credentials` is also a 401, but it is a failed login, not an ended session. */
const SESSION_ENDED = new Set(['auth.unauthenticated', 'auth.session_revoked']);

/**
 * Cross-cutting reactions to API errors (spec 5.8): an ended session goes through
 * `/api/session/end`, which clears the cookies and lands on login; a missing
 * legal acceptance re-renders the server tree so the gate appears.
 */
export function handleSessionError(error: unknown, effects: { refresh(): void }): void {
  if (!(error instanceof ApiError)) return;

  if (SESSION_ENDED.has(error.code)) {
    const { pathname, search } = window.location;
    const params = new URLSearchParams({
      locale: resolveLocale(pathname.split('/')[1]),
      next: `${pathname}${search}`,
    });
    hardNavigate(`/api/session/end?${params}`);
    return;
  }
  if (error.code === 'legal.acceptance_required') effects.refresh();
}
