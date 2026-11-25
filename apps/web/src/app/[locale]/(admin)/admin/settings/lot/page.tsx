import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { LotSettings } from '@/features/admin/lot/LotSettings';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.lot');
  return { title: t('title') };
}

/** Configuración › Parqueo. The client screen queries the admin BFF. */
export default async function AdminLotPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <LotSettings />;
}
