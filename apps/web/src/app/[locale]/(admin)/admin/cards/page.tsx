import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CardsPage } from '@/features/admin/cards/CardsPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.cards');
  return { title: t('title') };
}

/** Usuarios › Tarjetas. The client page queries the admin BFF; the filters live in the URL. */
export default async function AdminCardsPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return (
    <Suspense>
      <CardsPage />
    </Suspense>
  );
}
