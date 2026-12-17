import { freshness, type Confidence } from '../lib/freshness.js';
import type { Ticket } from './ports.js';

/**
 * How fresh a ticket is. A citizen report decays (15 and 30 minutes, reset by a confirmation).
 * A food run does not decay: it expires when its food passes the time limit.
 */
export function ticketFreshness(t: Ticket, nowMs: number): { confidence: Confidence; ageMs: number; stale: boolean } {
  if (t.food) return { confidence: 'high', ageMs: Math.max(0, nowMs - t.createdAt), stale: nowMs >= t.food.safeUntil };
  return freshness({ baseConfidence: t.baseConfidence, lastConfirmedAtMs: t.lastConfirmedAt, nowMs });
}
