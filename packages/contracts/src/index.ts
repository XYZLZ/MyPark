export type { paths, components } from './openapi';
export { ERROR_CODES, type ErrorCode } from './error-codes';
export {
  ApiError,
  parseEnvelope,
  parseListEnvelope,
  parseNoContent,
  metaSchema,
  pageSchema,
  errorBodySchema,
  errorEnvelopeSchema,
  successEnvelope,
  listEnvelope,
  type Meta,
  type Page,
  type ApiSuccess,
  type ApiList,
  type ErrorEnvelope,
} from './envelope';
export {
  healthSchema,
  readinessChecksSchema,
  readinessSchema,
  toHealthState,
  type ApiHealthState,
  type HealthProbeResult,
  type Health,
  type ReadinessChecks,
  type Readiness,
} from './health';
export * from './desk/attendant';
export * from './desk/desk';
export * from './m1/auth';
export * from './m1/legal';
export * from './m1/normalize';
export * from './m1/user';
export * from './m1/validation';
export * from './m1/vehicle';
export * from './m2/availability';
export * from './m2/lot';
export * from './m2/simulator';
export * from './m2/spaces';
export * from './m2/tariff';
export * from './m2/live';
export * from './m2/registry';
export * from './sse/parser';
export * from './sse/url';
export * from './m3/errors';
export * from './m3/pay';
export * from './m3/pay-flow';
export * from './m3/qr';
export * from './m3/quote';
export * from './m3/receipt';
export * from './m3/reservation';
export * from './m3/rules';
export * from './m4/admin';
export * from './m4/analytics';
export * from './m4/config';
export * from './m4/hours';
export * from './m4/monitoring';
export * from './spaces/admin';
export * from './spaces/layout';
