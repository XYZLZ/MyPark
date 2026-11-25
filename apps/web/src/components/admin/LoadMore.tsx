'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';

/** The keyset "Cargar más" under a list (§9.2). Renders nothing once the last page is in. */
export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  const t = useTranslations('admin.common');
  if (!hasMore) return null;
  return (
    <div className="flex justify-center py-4">
      <Button variant="outline" loading={loading} loadingLabel={t('loadingMore')} onClick={onClick}>
        {t('loadMore')}
      </Button>
    </div>
  );
}
