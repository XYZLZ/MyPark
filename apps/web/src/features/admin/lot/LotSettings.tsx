'use client';

import { ApiError } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { getLot } from '../api';
import { adminKeys } from '../keys';
import { useAdminLive } from '../live/useAdminLive';
import { Closures } from './Closures';
import { LotForm } from './LotForm';

/** Configuración › Parqueo (§6.1): the lot form, its opening hours and its closures. */
export function LotSettings() {
  const t = useTranslations('admin.lot');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: adminKeys.lot, queryFn: ({ signal }) => getLot(signal) });
  const lot = query.data;

  // A closure starting or ending on its own (the boundary job) reaches the lot only through availability: read the lot again.
  const liveStatus = useAdminLive().availability?.status;
  useEffect(() => {
    if (liveStatus && lot && liveStatus !== lot.status) void queryClient.invalidateQueries({ queryKey: adminKeys.lot });
  }, [liveStatus, lot, queryClient]);

  let body: ReactNode;
  if (lot) {
    body = (
      <div className="flex flex-col gap-4">
        <LotForm lot={lot} />
        <Closures lot={lot} />
      </div>
    );
  } else if (query.isError) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      {body}
    </div>
  );
}
