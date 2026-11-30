import { apiFetch } from '@/lib/api/client';
import { attendantMeSchema, attendantPassSchema, parseEnvelope, passScanResultSchema } from '@mypark/contracts';
import type { AttendantMe, AttendantPass, PassScanResult } from '@mypark/contracts';

const BASE = '/api/attendant/v1';

const parseMe = parseEnvelope(attendantMeSchema);
const parseScan = parseEnvelope(passScanResultSchema);
const parsePass = parseEnvelope(attendantPassSchema);

export const attendantKeys = { me: ['attendant', 'me'] as const };

export function getAttendantMe(signal?: AbortSignal): Promise<AttendantMe> {
  return apiFetch(`${BASE}/me`, parseMe, { signal });
}

/** The code is the scanned text or what was typed; it only travels in this body. */
export function scanPass(code: string): Promise<PassScanResult> {
  return apiFetch(`${BASE}/passes/scan`, parseScan, { method: 'POST', body: { code } });
}

export function checkInPass(id: string): Promise<AttendantPass> {
  return apiFetch(`${BASE}/passes/${encodeURIComponent(id)}/check-in`, parsePass, { method: 'POST', body: {} });
}

export function checkOutPass(id: string): Promise<AttendantPass> {
  return apiFetch(`${BASE}/passes/${encodeURIComponent(id)}/check-out`, parsePass, { method: 'POST', body: {} });
}
