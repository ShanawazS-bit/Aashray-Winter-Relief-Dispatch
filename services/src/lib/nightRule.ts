/**
 * Night rule (CLAUDE.md, Source-of-Truth §8).
 * 10 PM to 6 AM IST: no solo dispatch. A run needs two accepted volunteers or a
 * verified NGO partner vehicle. Applies to runs that START or END in the window.
 */
const IST_OFFSET_MIN = 5 * 60 + 30;
const NIGHT_START_MIN = 22 * 60; // 22:00 IST
const NIGHT_END_MIN = 6 * 60; // 06:00 IST
const MAX_RUN_MS = 8 * 60 * 60_000; // night window is 8 h; longer runs are always treated as night

export function istMinuteOfDay(ms: number): number {
  const utcMin = Math.floor(ms / 60_000);
  return (((utcMin + IST_OFFSET_MIN) % 1440) + 1440) % 1440;
}

export function isNightInstant(ms: number): boolean {
  const m = istMinuteOfDay(ms);
  return m >= NIGHT_START_MIN || m < NIGHT_END_MIN;
}

/**
 * True if any part of [startMs, endMs] falls in the night window.
 * Because the day window (16 h) is longer than any run we accept (8 h), a run whose
 * endpoints are both in daytime cannot contain a night window in between.
 */
export function isNightRun(startMs: number, endMs: number): boolean {
  if (endMs < startMs) return true; // malformed input: be conservative
  if (endMs - startMs > MAX_RUN_MS) return true;
  return isNightInstant(startMs) || isNightInstant(endMs);
}

/** Estimated run duration: travel at a conservative urban speed plus handoff time. */
export function estimateRunMs(distanceKm: number): number {
  const KMH = 15;
  const HANDOFF_MIN = 30;
  return Math.ceil((distanceKm / KMH) * 60 + HANDOFF_MIN) * 60_000;
}

export type AcceptorKind = 'volunteer' | 'partner_vehicle';

export interface Acceptor {
  volunteerId: string;
  kind: AcceptorKind;
  verified: boolean;
}

export type AcceptDecision =
  | { outcome: 'assigned'; team: string[] }
  | { outcome: 'pending_second_accept'; team: string[] }
  | { outcome: 'rejected'; reason: 'NOT_VERIFIED_FOR_NIGHT' | 'SAME_VOLUNTEER' | 'NOT_ACCEPTING' | 'PAIR_NOT_VERIFIED' | 'PAIR_NEEDS_OPEN_TICKET' };

/**
 * Pure decision for an accept. `current` is the ticket's state and its existing
 * first acceptor (if any). The caller performs the conditional write.
 */
export function decideAccept(args: {
  night: boolean;
  current: 'matching' | 'pending_second_accept' | string;
  firstAcceptorId?: string;
  acceptor: Acceptor;
  /** The acceptor's buddy, already checked to be approved, paired back and free. */
  buddy?: Acceptor;
}): AcceptDecision {
  const { night, current, firstAcceptorId, acceptor, buddy } = args;

  // Buddy team: a pre-paired pair accepts as ONE unit (one atomic accept, both claimed).
  // At night both must be verified; then the pair already satisfies the two-person rule.
  if (buddy) {
    if (current !== 'matching') return { outcome: 'rejected', reason: 'PAIR_NEEDS_OPEN_TICKET' };
    if (night && !(acceptor.verified && buddy.verified)) return { outcome: 'rejected', reason: 'PAIR_NOT_VERIFIED' };
    return { outcome: 'assigned', team: [acceptor.volunteerId, buddy.volunteerId] };
  }

  if (!night) {
    if (current !== 'matching') return { outcome: 'rejected', reason: 'NOT_ACCEPTING' };
    return { outcome: 'assigned', team: [acceptor.volunteerId] };
  }

  // Night: only verified volunteers may accept.
  if (!acceptor.verified) return { outcome: 'rejected', reason: 'NOT_VERIFIED_FOR_NIGHT' };

  if (current === 'matching') {
    if (acceptor.kind === 'partner_vehicle') {
      return { outcome: 'assigned', team: [acceptor.volunteerId] };
    }
    return { outcome: 'pending_second_accept', team: [acceptor.volunteerId] };
  }

  if (current === 'pending_second_accept') {
    if (!firstAcceptorId) return { outcome: 'rejected', reason: 'NOT_ACCEPTING' };
    if (firstAcceptorId === acceptor.volunteerId) return { outcome: 'rejected', reason: 'SAME_VOLUNTEER' };
    return { outcome: 'assigned', team: [firstAcceptorId, acceptor.volunteerId] };
  }

  return { outcome: 'rejected', reason: 'NOT_ACCEPTING' };
}
