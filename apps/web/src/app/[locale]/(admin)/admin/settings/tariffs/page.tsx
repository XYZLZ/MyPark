import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { TariffsPage } from '@/features/admin/tariffs/TariffsPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.tariffs');
  return { title: t('title') };
}

/** Configuración › Tarifas. The client screen queries the admin BFF. */
export default async function AdminTariffsPageRoute() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <TariffsPage />;
}
