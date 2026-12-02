import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ArrivalExceptionsList } from '@/features/admin/arrival-exceptions/ArrivalExceptionsList';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.arrivalExceptions');
  return { title: t('listTitle') };
}

/** Excepciones de llegada. The client list queries the admin BFF; the date range lives in the URL. */
export default async function AdminArrivalExceptionsPage() {
  const gate = await requireAdmin(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return (
    <Suspense>
      <ArrivalExceptionsList />
    </Suspense>
  );
}
