import type { Vehicle } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId } from 'react';

/** The driver's vehicles as a radio group. Native radios keep the arrow keys and the group semantics. */
export function VehicleChoice({
  vehicles,
  value,
  onChange,
  currentId,
}: {
  vehicles: Vehicle[];
  value: string;
  onChange(id: string): void;
  /** Marks the vehicle a reservation already has (change vehicle). */
  currentId?: string;
}) {
  const t = useTranslations('reserve.vehicle');
  const r = useTranslations('reservations');
  const labelId = useId();
  const name = useId();

  return (
    <div className="flex flex-col gap-2">
      <p id={labelId} className="text-sm font-medium text-ink">
        {t('title')}
      </p>
      <div role="radiogroup" aria-labelledby={labelId} className="flex flex-col gap-2">
        {vehicles.map((vehicle) => (
          <label key={vehicle.id} className="block cursor-pointer">
            <input
              type="radio"
              name={name}
              value={vehicle.id}
              checked={vehicle.id === value}
              onChange={() => onChange(vehicle.id)}
              className="peer sr-only"
            />
            <span className="flex min-h-12 flex-wrap items-center gap-x-3 rounded-control border border-control-line bg-surface px-4 py-2 text-ink peer-checked:border-2 peer-checked:border-brand-navy peer-checked:bg-brand-sky peer-focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]">
              <span className="font-semibold">{vehicle.plate}</span>
              <span className="text-sm text-ink-muted">
                {vehicle.make} {vehicle.model} · {vehicle.color}
                {vehicle.id === currentId ? ` · ${r('changeVehicleCurrent')}` : ''}
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
