import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { ChangeVehicleForm } from '@/features/reservations/ChangeVehicleForm';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireDriver } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('changeVehicle') };
}

/** Change vehicle (M3C-23). The client loads the reservation, so it never decides from a stale copy. */
export default async function ChangeVehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireDriver(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  return <ChangeVehicleForm id={id} />;
}
