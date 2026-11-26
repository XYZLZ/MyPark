import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { PoliciesPage } from '@/features/admin/policies/PoliciesPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.policies');
  return { title: t('title') };
}

/** Configuración › Políticas. The client screen queries the admin BFF. */
export default async function AdminPoliciesPageRoute() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <PoliciesPage />;
}
