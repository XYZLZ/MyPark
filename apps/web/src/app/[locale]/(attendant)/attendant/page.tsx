import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { CheckInScreen } from '@/features/attendant/CheckInScreen';
import { RefreshOnMount } from '@/features/session/RefreshOnMount';
import { resolveLocale } from '@/i18n/routing';
import { requireAttendant } from '@/lib/auth/guards';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendant');
  return { title: t('scan.title') };
}

/** The attendant's only screen. The layout renders the blocked states; a page that is not ready refreshes into them. */
export default async function AttendantPage() {
  const gate = await requireAttendant(resolveLocale(await getLocale()));
  if (gate.state !== 'ready') return <RefreshOnMount />;

  return <CheckInScreen me={gate.me} />;
}
