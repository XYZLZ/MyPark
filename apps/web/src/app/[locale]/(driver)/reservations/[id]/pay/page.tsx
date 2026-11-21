import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { PayForm } from '@/features/reservations/pay/PayForm';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireDriver } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pay');
  return { title: t('title') };
}

/** Pay, step 2. The client loads the reservation itself, so a revisit never trusts a stale copy. */
export default async function PayReservationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireDriver(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  return <PayForm id={id} />;
}
