/**
 * Freshness decay (CLAUDE.md dispatch rules).
 * Unclaimed reports lose one confidence level at 15 minutes and go stale at 30
 * unless confirmed. A confirmation (duplicate report) resets the clock.
 * Age counts from capture time, so an old offline report can arrive already stale.
 *
 * Computed lazily from timestamps: deterministic, idempotent, needs no timer to be correct.
 */
export const DECAY_MS = 15 * 60_000;
export const STALE_MS = 30 * 60_000;

export type Confidence = 'high' | 'medium' | 'low';

const LEVELS: Confidence[] = ['high', 'medium', 'low'];

export interface Freshness {
  confidence: Confidence;
  stale: boolean;
  ageMs: number;
}

export function freshness(args: {
  baseConfidence: Confidence;
  /** capturedAt of the first report, or of the latest confirmation if later. */
  lastConfirmedAtMs: number;
  nowMs: number;
}): Freshness {
  const ageMs = Math.max(0, args.nowMs - args.lastConfirmedAtMs);
  const stale = ageMs >= STALE_MS;
  let idx = LEVELS.indexOf(args.baseConfidence);
  if (ageMs >= DECAY_MS) idx = Math.min(idx + 1, LEVELS.length - 1);
  return { confidence: LEVELS[idx] ?? 'low', stale, ageMs };
}

/** Clamp a client-supplied capture time: never in the future, never older than 24 h. */
export function clampCapturedAt(clientMs: number | undefined, serverNowMs: number): number {
  if (clientMs === undefined || !Number.isFinite(clientMs)) return serverNowMs;
  if (clientMs > serverNowMs) return serverNowMs;
  return Math.max(clientMs, serverNowMs - 24 * 60 * 60_000);
}
