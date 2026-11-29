import type { ReactNode } from 'react';
import { readPublicApiOrigin } from '@/lib/env/public-api';
import { ActiveReservationCard } from '@/features/reservations/ActiveReservationCard';
import { LotErrorPanel } from './components/LotErrorPanel';
import { LotLive } from './LotLive';
import { loadLotSnapshot } from './server';

/**
 * Loads the lot on the server and hands it to the live block, or renders the error panel when
 * the API is down (M2B-17). On the home it passes the actions through, so they show either way. The home puts this in a `Suspense`, so nothing here delays the hero.
 */
export async function LotSection({ variant, actions, className, signedIn = false, initialLevel, highlight }: { variant: 'home' | 'compact'; actions?: ReactNode; /** Home only: a signed-in visitor also gets the active-reservation card. It hides itself for an admin session (403). */ signedIn?: boolean; /** The level and space from `?level=&space=`, already validated. */ initialLevel?: string; highlight?: string; /** Grid placement of the error panel, set by the caller: the home puts it in the second column, the console has one column. */ className?: string }) {
  const [snapshot, apiOrigin] = [await loadLotSnapshot(), readPublicApiOrigin()];
  if (!snapshot) {
    return (
      <>
        <div data-slot="lot-error" className={className}>
          <LotErrorPanel />
        </div>
        {actions}
      </>
    );
  }
  const card = signedIn ? <ActiveReservationCard lotId={snapshot.lot.id} origin={apiOrigin} /> : undefined;
  return <LotLive variant={variant} lotId={snapshot.lot.id} apiOrigin={apiOrigin} snapshot={snapshot} actions={actions} reservationCard={card} initialLevel={initialLevel} highlight={highlight} signedIn={signedIn} />;
}
