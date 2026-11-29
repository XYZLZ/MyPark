import { assignedSpace, spaceMapQuery, type Reservation } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';

/**
 * The reservation's assigned space (design U-3, D16): the space with its level and block, a link to
 * the map and the reassignment note, or the waiting copy while none is free. Nothing once the car is
 * inside or the reservation is not confirmed. `compact` keeps only the line (the QR panel).
 */
export function AssignedSpace({ reservation, compact = false }: { reservation: Reservation; compact?: boolean }) {
  const t = useTranslations('reservations.space');
  const state = assignedSpace(reservation);
  if (!state) return null;

  if (state.state === 'assigning') {
    return (
      <div className="grid gap-1" role="status">
        <p className="font-bold text-brand-navy">{t('assigning')}</p>
        {compact ? null : <p className="text-sm text-ink-muted">{t('waiting')}</p>}
      </div>
    );
  }

  const { space } = state;
  return (
    <div className="grid gap-1">
      <p className="font-bold text-brand-navy">
        {t('line', { code: space.code, level: space.level.name, block: space.block.name })}
      </p>
      {compact ? null : (
        <>
          <p className="text-sm text-ink-muted">{t('note')}</p>
          <Link
            href={{ pathname: '/', query: spaceMapQuery(space), hash: 'lot-map' }}
            className="w-fit text-sm font-semibold text-brand-navy underline underline-offset-2"
          >
            {t('map')}
          </Link>
        </>
      )}
    </div>
  );
}
