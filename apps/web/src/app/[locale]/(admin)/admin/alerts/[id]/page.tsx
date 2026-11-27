import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { AlertDetailView } from '@/features/admin/alerts/AlertDetail';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.alerts');
  return { title: t('detailTitle') };
}

export default async function AdminAlertDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <AlertDetailView id={id} />;
}
