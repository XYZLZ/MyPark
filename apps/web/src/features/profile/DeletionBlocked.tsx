'use client';

import type { DeletionBlockReason } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Link } from '@/i18n/navigation';

/** Why the account cannot be deleted yet, in the order the server reports the reasons. */
export function DeletionBlocked({ reasons }: { reasons: readonly DeletionBlockReason[] }) {
  const t = useTranslations();
  const ref = useRef<HTMLDivElement>(null);

  // Like every failed-submit banner, it takes focus so the explanation is announced.
  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <Banner tone="error" ref={ref}>
      <p className="mb-2 font-bold">{t('errors.account.deletion_blocked')}</p>
      <ul className="list-disc space-y-1 pl-5">
        {reasons.map((reason) => (
          <li key={reason}>
            {t(`errors.account.deletion_blocked_reasons.${reason}`)}
            {reason === 'active_reservation' ? (
              <>
                {' '}
                <Link href="/reservations" className="font-semibold underline">
                  {t('common.nav.reservations')}
                </Link>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </Banner>
  );
}
