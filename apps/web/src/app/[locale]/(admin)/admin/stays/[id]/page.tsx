import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { StayDetail } from '@/features/admin/stays/StayDetail';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.stays');
  return { title: t('detailTitle') };
}

export default async function AdminStayDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <StayDetail id={id} />;
}
