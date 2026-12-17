import { canCarry } from '../lib/food.js';
import { expireBooking } from './food.js';
/**
 * Tier 2 dispatch timing (Source-of-Truth §4.6, §8):
 *  - Wave dispatch: wake the closest 5 free volunteers, then 90 s later the next 10. Never a
 *    broadcast to everyone.
 *  - No-movement timer: 20 minutes after a team is assigned, if nothing has happened (no
 *    en-route, no handoff, no code), release the team and the bed hold and re-queue the ticket.
 *    The night rule is never relaxed by a re-queue.
 * Timers are at-least-once, so every handler re-reads the ticket and checks state and version.
 */
import { cellCentre, haversineKm, zonesAround } from '../lib/geo.js';
import { log } from '../lib/log.js';
import type { TicketState } from '../lib/states.js';
import type { Deps, Ticket, TimerPayload, Volunteer } from './ports.js';

/** Volunteers woken per wave: the closest 5, then the next 10. */
export const WAVES = [5, 10] as const;
export const WAVE_GAP_MS = 90_000;
export const NO_MOVEMENT_MS = 20 * 60_000;
/** A volunteer counts as on shift if their app reported a rough area this recently. */
export const ON_SHIFT_MS = 12 * 60 * 60_000;

const OPEN: TicketState[] = ['matching', 'pending_second_accept'];
const SYSTEM = { actorRole: 'system' as const, actorPseudoId: 'system' };

export const waveTimerName = (t: Pick<Ticket, 'ticketId' | 'dispatchAttempt'>, wave: number) => `wave-${t.ticketId}-${t.dispatchAttempt}-${wave}`;
export const noMovementTimerName = (t: Pick<Ticket, 'ticketId' | 'dispatchAttempt'>) => `nomove-${t.ticketId}-${t.dispatchAttempt}`;

/** Free volunteers near the ticket, closest first (by the centre of their ~5 km cell). */
async function nearbyFree(deps: Deps, t: Ticket): Promise<Volunteer[]> {
  const now = deps.clock.now();
  const vols = await deps.repo.listAvailableVolunteersInZones(zonesAround(t.lat, t.lng), {
    verifiedOnly: t.nightRun === true,
    seenSince: now - ON_SHIFT_MS,
  });
  const dist = (v: Volunteer) => (v.areaCell ? haversineKm(t, cellCentre(v.areaCell)) : Infinity);
  // Bulk vessels wake only volunteers with a car or van (set by a coordinator); packs wake anyone.
  return vols
    .filter((v) => v.kind !== 'donor' && (!t.food || canCarry(t.food.packaging, v.vehicleType)))
    .sort((a, b) => dist(a) - dist(b) || a.volunteerId.localeCompare(b.volunteerId));
}

/**
 * Send wave `n` (1-based) if the ticket is still open and that wave has not gone out. The
 * ticket records the wave and who was pinged BEFORE the ping, conditional on version, so a
 * retried timer never pings twice. Schedules the next wave if there is one.
 */
export async function sendWave(deps: Deps, ticketId: string, n: number): Promise<number> {
  if (n < 1 || n > WAVES.length) return 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    const t = await deps.repo.getTicket(ticketId);
    if (!t || !OPEN.includes(t.status) || t.safeguarding) return 0;
    if ((t.wave ?? 0) >= n) return 0; // already sent
    const already = new Set([...(t.notifiedIds ?? []), ...(t.firstAcceptorId ? [t.firstAcceptorId] : [])]);
    const next = (await nearbyFree(deps, t)).filter((v) => !already.has(v.volunteerId)).slice(0, WAVES[n - 1]);
    const ids = next.map((v) => v.volunteerId);
    const updated = await deps.repo.updateIfVersion(ticketId, t.version, { wave: n, notifiedIds: [...(t.notifiedIds ?? []), ...ids] }, deps.clock.now());
    if (!updated) continue; // lost a race (an accept, a duplicate report): re-read
    if (ids.length > 0) await deps.notifier.notifyNewTicket(ids, ticketId);
    if (n < WAVES.length) await deps.timers.set(waveTimerName(t, n + 1), deps.clock.now() + WAVE_GAP_MS, { kind: 'wave', ticketId, wave: n + 1 });
    log.info('dispatch wave', { ticketId, step: n, count: ids.length });
    return ids.length;
  }
  return 0;
}

/** After an assignment: start the no-movement timer for this exact ticket version. */
export async function startNoMovementTimer(deps: Deps, t: Ticket) {
  await deps.timers.set(noMovementTimerName(t), deps.clock.now() + NO_MOVEMENT_MS, { kind: 'no_movement', ticketId: t.ticketId, version: t.version });
}

/** The team moved (en route, at the shelter, closed): the timer is no longer needed. */
export async function clearNoMovementTimer(deps: Deps, t: Pick<Ticket, 'ticketId' | 'dispatchAttempt'>) {
  await deps.timers.clear(noMovementTimerName(t));
}

/**
 * No movement 20 minutes after assignment: release the team and the bed, and re-queue. Only if
 * the ticket is still `assigned` at exactly the version the timer was set for: any progress
 * (en route, a code, a duplicate report) bumps the version and makes this a no-op.
 */
export async function requeueIfNoMovement(deps: Deps, ticketId: string, version: number): Promise<boolean> {
  const t = await deps.repo.getTicket(ticketId);
  if (!t || t.status !== 'assigned' || t.version !== version || t.safeguarding) return false;
  const now = deps.clock.now();
  const team = [...new Set(t.team ?? [])];
  const attempt = t.dispatchAttempt + 1;
  const updated = await deps.repo.transition({
    ticketId,
    from: ['assigned'],
    expectedVersion: t.version,
    to: 'triaged',
    set: { dispatchAttempt: attempt, wave: 0, notifiedIds: [] },
    remove: ['team', 'firstAcceptorId', 'supplyHold', 'taskToken', 'nightRun'],
    releaseVolunteers: team,
    event: { ...SYSTEM, reasonCode: 'NO_MOVEMENT_REQUEUE' },
    nowMs: now,
  });
  if (!updated) return false;
  await deps.repo.releaseHold(ticketId);
  await deps.workflow.start(ticketId, attempt, true);
  log.warn('no movement: re-queued', { ticketId, count: team.length });
  return true;
}

/** Entry point for every timer (the timer Lambda, and LocalTimers in dev and tests). */
export async function onTimer(deps: Deps, p: TimerPayload): Promise<void> {
  if (p.kind === 'wave') await sendWave(deps, p.ticketId, p.wave);
  else if (p.kind === 'no_movement') await requeueIfNoMovement(deps, p.ticketId, p.version);
  else if (p.kind === 'booking_expiry') await expireBooking(deps, p.ticketId);
}
