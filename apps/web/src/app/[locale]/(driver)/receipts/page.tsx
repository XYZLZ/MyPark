import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { ReceiptList } from '@/features/payments/ReceiptList';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireDriver } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('receipts');
  return { title: t('title') };
}

export default async function ReceiptsPage() {
  const gate = await requireDriver(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;
  return <ReceiptList />;
}
