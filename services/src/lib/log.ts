import { Logger } from '@aws-lambda-powertools/logger';

/**
 * Logging allowlist. Never log images, exact coordinates, phone numbers or task tokens:
 * only the keys below can reach CloudWatch, everything else is dropped.
 */
const SAFE_KEYS = new Set([
  'ticketId',
  'reportId',
  'reason',
  'reasonCode',
  'from',
  'to',
  'status',
  'count',
  'outcome',
  'step',
  'errorName',
  'attempt',
  'durationMs',
]);

export const logger = new Logger({ serviceName: 'winter-relief-dispatch' });

export function safe(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SAFE_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) out[k] = v;
  }
  return out;
}

export const log = {
  info: (msg: string, fields: Record<string, unknown> = {}) => logger.info(msg, safe(fields)),
  warn: (msg: string, fields: Record<string, unknown> = {}) => logger.warn(msg, safe(fields)),
  error: (msg: string, fields: Record<string, unknown> = {}) => logger.error(msg, safe(fields)),
};
