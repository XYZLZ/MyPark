import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PlacesPage } from '@/features/admin/places/PlacesPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.places');
  return { title: t('title') };
}

/** Configuración › Lugares alternos. The client page queries the admin BFF. */
export default async function AdminPlacesPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return (
    <Suspense>
      <PlacesPage />
    </Suspense>
  );
}
