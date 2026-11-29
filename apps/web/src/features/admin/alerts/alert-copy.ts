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

/** `space_unassigned` reason codes (details.reason) that have their own title. */
const SPACE_REASON_KEYS: Record<string, string> = {
  no_space: 'spaceUnassigned',
  no_accessible_space: 'spaceUnassignedAccessible',
};

/** System resolution notes with a label (`admin.alerts.notes.*`). Any other note is an admin's text and shows raw. */
export const RESOLUTION_NOTE_KEYS: Record<string, string> = {
  space_assigned: 'spaceAssigned',
  reservation_closed: 'reservationClosed',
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
  const reasons = kind === 'refund_failed' ? REFUND_REASON_KEYS : kind === 'space_unassigned' ? SPACE_REASON_KEYS : null;
  const key = reason !== null && reasons && Object.hasOwn(reasons, reason) ? reasons[reason] : KIND_KEYS[kind];
  return `admin.alerts.kinds.${key}`;
}
