import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { DevicesPage } from '@/features/admin/devices/DevicesPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.devices');
  return { title: t('title') };
}

/** Configuración › Dispositivos. The client page queries the admin BFF. */
export default async function AdminDevicesPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return (
    <Suspense>
      <DevicesPage />
    </Suspense>
  );
}
