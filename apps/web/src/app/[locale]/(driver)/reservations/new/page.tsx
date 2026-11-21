import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { LotErrorPanel } from '@/features/lot/components/LotErrorPanel';
import { ReserveForm } from '@/features/reservations/reserve/ReserveForm';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { listLots } from '@/lib/api/server';
import { requireDriver } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reserve');
  return { title: t('title') };
}

export default async function NewReservationPage() {
  const gate = await requireDriver(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  // The first lot, as on the home page. No lot (or an API failure) shows the M2 lot error panel.
  const lots = await listLots().catch(() => []);
  const lot = lots[0];
  if (!lot) return <LotErrorPanel />;

  return <ReserveForm lotId={lot.id} />;
}
