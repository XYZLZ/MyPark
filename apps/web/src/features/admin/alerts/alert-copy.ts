import type { AlertKind } from '@mypark/contracts';

/** `refund_failed` reason codes (details.reason) that have their own title. `max_attempts` is the kind's own title. */
const REFUND_REASON_KEYS: Record<string, string> = {
  max_attempts: 'refundFailed',
  finalize_failed: 'refundFinalizeFailed',
  apply_failed: 'refundApplyFailed',
  duplicate_charge: 'refundDuplicateCharge',
  orphan_charge: 'refundOrphanCharge',
  gateway_inconsistent: 'refundGatewayInconsistent',
};

const KIND_KEYS: Record<AlertKind, string> = {
  refund_failed: 'refundFailed',
  reservation_unadmitted: 'reservationUnadmitted',
  stay_overrun: 'stayOverrun',
  sensor_drift: 'sensorDrift',
  space_unassigned: 'spaceUnassigned',
};

/** The `admin.alerts.kinds.*` key of an alert's title. An unknown reason falls back to the kind's title. */
export function alertTitleKey(kind: AlertKind, reason: string | null): string {
  const key = kind === 'refund_failed' && reason !== null ? (REFUND_REASON_KEYS[reason] ?? KIND_KEYS[kind]) : KIND_KEYS[kind];
  return `admin.alerts.kinds.${key}`;
}
