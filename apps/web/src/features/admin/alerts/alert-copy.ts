import type { AlertKind, AlertSummary } from '@mypark/contracts';

/** The order the open view groups alerts in: money first, then the guests who are stuck, then the lot. */
export const ALERT_GROUP_ORDER = ['refund_failed', 'reservation_unadmitted', 'stay_overrun', 'sensor_drift'] as const satisfies readonly AlertKind[];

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
};

/** The `admin.alerts.kinds.*` key of an alert's title. An unknown reason falls back to the kind's title. */
export function alertTitleKey(kind: AlertKind, reason: string | null): string {
  const key = kind === 'refund_failed' && reason !== null ? (REFUND_REASON_KEYS[reason] ?? KIND_KEYS[kind]) : KIND_KEYS[kind];
  return `admin.alerts.kinds.${key}`;
}

/** Groups in the fixed order; a kind with no rows is dropped. Rows keep their incoming (newest first) order. */
export function groupAlerts(rows: AlertSummary[]): { kind: AlertKind; rows: AlertSummary[] }[] {
  return ALERT_GROUP_ORDER.map((kind) => ({ kind, rows: rows.filter((row) => row.kind === kind) })).filter((group) => group.rows.length > 0);
}
