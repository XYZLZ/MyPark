import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AccountBlocked } from '@/features/account/AccountBlocked';
import { LogoutButtons } from '@/features/profile/LogoutButtons';
import { SessionUnavailable } from '@/features/session/SessionUnavailable';
import { resolveLocale } from '@/i18n/routing';
import { requireAttendant } from '@/lib/auth/guards';

// The desk has no navigation: the brand line, the place name and sign-out. There is deliberately
// no loading.tsx here: streaming would start before forbidden() runs and the 403 would become a 200 (CC-7).
export default async function AttendantLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const gate = await requireAttendant(resolveLocale(locale));
  const t = await getTranslations();

  return (
    <>
      <header className="bg-surface">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-brand-navy">{t('common.appName')}</p>
            {gate.state === 'ready' ? <p className="truncate text-lg font-extrabold text-ink">{gate.me.place.name}</p> : null}
          </div>
          {gate.state === 'ready' ? <LogoutButtons scope="this" /> : null}
        </div>
        {/* Decorative: brand-orange never carries text or state. */}
        <div aria-hidden="true" className="h-[3px] bg-brand-orange" />
      </header>
      <main id="main" className="mx-auto flex w-full max-w-xl min-w-0 flex-1 flex-col px-4 py-6">
        {gate.state === 'ready' ? (
          children
        ) : gate.state === 'suspended' ? (
          <AccountBlocked />
        ) : gate.state === 'place_unavailable' ? (
          <div className="flex flex-1 flex-col items-start gap-4 py-10">
            <h1 className="text-2xl font-bold text-balance">{t('attendant.layout.placeUnavailableTitle')}</h1>
            <p className="text-ink-muted">{t('errors.attendant.place_unavailable')}</p>
            <LogoutButtons scope="this" />
          </div>
        ) : (
          <SessionUnavailable />
        )}
      </main>
    </>
  );
}
