import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { MyReservations } from '@/features/reservations/MyReservations';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { listLots } from '@/lib/api/server';
import { requireDriver } from '@/lib/auth/guards';
import { readPublicApiOrigin } from '@/lib/env/public-api';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('title') };
}

/** The lot id and the API origin only feed the live refetch; the page works without them. */
export default async function ReservationsPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const gate = await requireDriver(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  const { notice } = await searchParams;
  const lots = await listLots().catch(() => []);
  return (
    <MyReservations
      lotId={lots[0]?.id}
      origin={readPublicApiOrigin()}
      notice={notice === 'vehicle_change_closed' ? notice : undefined}
    />
  );
}
