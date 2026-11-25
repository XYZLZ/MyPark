import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { AdminPageTitle } from '@/components/shell/AdminPageTitle';
import { LiveAlertBell } from '@/components/shell/LiveAlertBell';
import { LanguageSwitch } from '@/components/ui/LanguageSwitch';
import { AdminMenu } from '@/features/admin/AdminMenu';
import { AccountBlocked } from '@/features/account/AccountBlocked';
import { LogoutButtons } from '@/features/profile/LogoutButtons';
import { PersistedLanguageSwitch } from '@/features/session/PersistedLanguageSwitch';
import { SessionUnavailable } from '@/features/session/SessionUnavailable';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

// Admin pages live under (admin)/admin/. There is deliberately no loading.tsx here:
// streaming would start before forbidden() runs and the 403 would become a 200 (CC-7).
export default async function AdminLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const gate = await requireAdmin(resolveLocale(locale));
  const ready = gate.state === 'ready';

  return (
    <AppShell
      variant={ready ? 'admin' : 'guest'}
      languageSwitch={ready ? <PersistedLanguageSwitch appearance="on-light" /> : <LanguageSwitch appearance="on-light" />}
      headerTitle={ready ? <AdminPageTitle /> : undefined}
      headerEnd={
        ready ? (
          <>
            <LiveAlertBell />
            <AdminMenu name={gate.user.first_name} />
          </>
        ) : null
      }
      sidebarFooter={ready ? <LogoutButtons scope="this" appearance="sidebar" /> : null}
    >
      <div className="mx-auto flex w-full max-w-[90rem] min-w-0 flex-1 flex-col px-4 py-8 lg:px-6">
        {ready ? children : gate.state === 'suspended' ? <AccountBlocked /> : <SessionUnavailable />}
      </div>
    </AppShell>
  );
}
