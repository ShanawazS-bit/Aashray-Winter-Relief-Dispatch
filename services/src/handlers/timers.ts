import { awsDeps } from '../adapters/aws/deps.js';
import { onTimer } from '../core/dispatch.js';
import type { TimerPayload } from '../core/ports.js';

const UUID = /^[0-9a-f-]{36}$/;

/** EventBridge Scheduler target. Validates the payload: anything unexpected is dropped. */
export const handler = async (e: Partial<TimerPayload>) => {
  if (!e || typeof e.ticketId !== 'string' || !UUID.test(e.ticketId)) throw new Error('bad timer input');
  if (e.kind === 'wave' && Number.isInteger(e.wave)) return onTimer(await awsDeps(), { kind: 'wave', ticketId: e.ticketId, wave: e.wave! });
  if (e.kind === 'no_movement' && Number.isInteger(e.version)) return onTimer(await awsDeps(), { kind: 'no_movement', ticketId: e.ticketId, version: e.version! });
  if (e.kind === 'booking_expiry') return onTimer(await awsDeps(), { kind: 'booking_expiry', ticketId: e.ticketId });
  throw new Error('bad timer input');
};
