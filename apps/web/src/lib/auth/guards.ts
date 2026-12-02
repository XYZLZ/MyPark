import 'server-only';
import { ApiError, type AttendantMe, type LegalCurrent, type User } from '@mypark/contracts';
import { cookies } from 'next/headers';
import { forbidden, redirect } from 'next/navigation';
import type { Locale } from '@/i18n/routing';
import { getAttendantMe, getLegalCurrent, getMe } from '@/lib/api/server';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/session/cookies';

export type DriverGate =
  | { state: 'ready'; user: User }
  | { state: 'legal'; user: User; legal: LegalCurrent }
  | { state: 'suspended' }
  | { state: 'unavailable' };

export type AdminGate = { state: 'ready'; user: User } | { state: 'suspended' } | { state: 'unavailable' };

/** The desk is blocked because its place was retired or switched off (`attendant.place_unavailable`). */
export type AttendantGate =
  | { state: 'ready'; me: AttendantMe }
  | { state: 'suspended' }
  | { state: 'unavailable' }
  | { state: 'place_unavailable' };

type Area = 'driver' | 'admin' | 'attendant';

type Identity<T> = { state: 'user'; user: T } | { state: 'suspended' } | { state: 'unavailable' };

const HOME = { driver: 'vehicles', admin: 'admin', attendant: 'attendant' } as const;
const LOGIN = { driver: 'login', admin: 'admin/login', attendant: 'attendant/login' } as const;

const home = (area: Area, locale: Locale) => `/${locale}/${HOME[area]}`;

/**
 * Who is asking, or a redirect. Cookies are tested by `?.value`: a cleared cookie is
 * still listed, with no value (spec 5.6). `redirect` throws, so it never sits in a try.
 */
async function identify<T>(area: Area, locale: Locale, load: () => Promise<T>): Promise<Identity<T>> {
  const store = await cookies();
  const access = Boolean(store.get(ACCESS_COOKIE)?.value);
  const refresh = Boolean(store.get(REFRESH_COOKIE)?.value);

  if (!access && !refresh) {
    redirect(`/${locale}/${LOGIN[area]}?next=${encodeURIComponent(home(area, locale))}`);
  }
  // The proxy could not refresh: transient, so the session is kept and the user may retry.
  if (!access) return { state: 'unavailable' };

  let user: T | undefined;
  let failure: ApiError | undefined;
  try {
    user = await load();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    failure = error;
  }
  if (user !== undefined) return { state: 'user', user };

  if (failure?.status === 401) {
    const params = new URLSearchParams({ locale, next: home(area, locale) });
    redirect(`/api/session/end?${params}`);
  }
  if (failure?.code === 'auth.account_suspended') return { state: 'suspended' };
  // An attendant session at the driver or admin API: Go answers 403 `auth.forbidden` (audience). Their area is /attendant.
  if (area !== 'attendant' && failure?.status === 403 && failure.code === 'auth.forbidden') redirect(`/${locale}/attendant`);
  throw failure;
}

export async function requireDriver(locale: Locale): Promise<DriverGate> {
  const who = await identify('driver', locale, getMe);
  if (who.state !== 'user') return who;
  // An admin cannot use the driver API (OC-16): send them to their own area (CC-24). So does an attendant.
  if (who.user.role === 'admin') redirect(`/${locale}/admin`);
  if (who.user.role === 'attendant') redirect(`/${locale}/attendant`);

  let legal: LegalCurrent;
  try {
    legal = await getLegalCurrent();
  } catch {
    // Without the current versions the gate cannot be decided, so block instead of skipping it.
    return { state: 'unavailable' };
  }
  const { terms_version, privacy_version } = who.user.legal;
  if (terms_version !== legal.terms.version || privacy_version !== legal.privacy.version) {
    return { state: 'legal', user: who.user, legal };
  }
  return { state: 'ready', user: who.user };
}

export async function requireAdmin(locale: Locale): Promise<AdminGate> {
  const who = await identify('admin', locale, getMe);
  if (who.state !== 'user') return who;
  // A real 403 (CC-7). The admin area is exempt from the legal gate (OC-15).
  if (who.user.role !== 'admin') forbidden();
  return { state: 'ready', user: who.user };
}

type DeskRead = { kind: 'me'; me: AttendantMe } | { kind: 'place_unavailable' };

/** The attendant profile, or the place-unavailable marker. A driver or admin token gets forbidden(), never a redirect: no loop with `identify`. */
async function loadDesk(): Promise<DeskRead> {
  try {
    return { kind: 'me', me: await getAttendantMe() };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      if (error.code === 'attendant.place_unavailable') return { kind: 'place_unavailable' };
      if (error.code === 'auth.forbidden') forbidden();
    }
    throw error;
  }
}

export async function requireAttendant(locale: Locale): Promise<AttendantGate> {
  const who = await identify('attendant', locale, loadDesk);
  if (who.state !== 'user') return who;
  return who.user.kind === 'me' ? { state: 'ready', me: who.user.me } : { state: 'place_unavailable' };
}
