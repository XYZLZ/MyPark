import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PlaceDetail } from '@/features/admin/places/PlaceDetail';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.places');
  return { title: t('title') };
}

/** Configuración › Lugares alternos › one place. The client page queries the admin BFF. */
export default async function AdminPlaceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  const { id } = await params;

  return (
    <Suspense>
      <PlaceDetail id={id} />
    </Suspense>
  );
}
