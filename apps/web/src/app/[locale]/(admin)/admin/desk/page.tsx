import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { DeskPage } from '@/features/admin/desk/DeskPage';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.desk');
  return { title: t('title') };
}

/** Mostrador. Client forms only: the codes come back once from a POST and live in component state. */
export default async function AdminDeskPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  return <DeskPage />;
}
