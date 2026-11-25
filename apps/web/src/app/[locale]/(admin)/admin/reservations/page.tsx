import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ReservationsList } from '@/features/admin/reservations/ReservationsList';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.reservations');
  return { title: t('title') };
}

/** Reservas. The client list queries the admin BFF; the filters live in the URL. */
export default async function AdminReservationsPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return (
    <Suspense>
      <ReservationsList />
    </Suspense>
  );
}
