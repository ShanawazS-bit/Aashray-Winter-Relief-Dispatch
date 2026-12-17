import { zonesAround } from '../lib/geo.js';
import { log } from '../lib/log.js';
import { rankSupply } from '../lib/match.js';
import { rankByTravel } from '../lib/routes.js';
import { isNightRun } from '../lib/nightRule.js';
import type { TicketState } from '../lib/states.js';
import { decideRoute, parseModelJson, priorityScore, validateTriage } from '../lib/triage.js';
import { sendWave } from './dispatch.js';
import { StepError } from './errors.js';
import { ticketFreshness } from './fresh.js';
import type { Deps, Ticket } from './ports.js';

export type StepResult = { next: 'continue' | 'stop' };

export const blurredKey = (ticketId: string) => `blurred/${ticketId}.jpg`;

/** A run: travel there at the routed (or estimated) time, plus 30 minutes for the handoff. */
export const runMs = (travelSeconds: number) => travelSeconds * 1000 + 30 * 60_000;

/** Escalation retries after losing a conditional-write race before giving up. */
export const ESCALATE_ATTEMPTS = 5;
const SYSTEM = { actorRole: 'system' as const, actorPseudoId: 'system' };

async function mustGet(deps: Deps, ticketId: string): Promise<Ticket> {
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new StepError('TICKET_MISSING');
  return t;
}

/** Non-terminal states the system may escalate from. Assigned runs are only escalated by the hold sweeper or a withdraw. */
const ESCALATABLE: TicketState[] = ['received', 'triaged', 'matching', 'pending_second_accept', 'stale'];

/**
 * Tell coordinators. Best effort: the escalation is already recorded and the ticket shows
 * in the queue, so a failed alert is logged, never allowed to undo or repeat the escalation.
 */
export async function alertCoordinators(deps: Deps, queue: 'P0' | 'P2', ticketId: string, reasonCode: string) {
  try {
    await deps.notifier.alertCoordinators(queue, ticketId, reasonCode);
  } catch (e) {
    log.error('coordinator alert failed', { ticketId, queue, error: (e as Error).name });
  }
}

export async function escalate(
  deps: Deps,
  ticketId: string,
  reason: string,
  queue: 'P0' | 'P2' = 'P2',
  from: TicketState[] = ESCALATABLE,
  extra: Partial<Ticket> = {},
): Promise<boolean> {
  // A lost race (someone else updated the ticket) re-reads and retries, a bounded number of times.
  for (let attempt = 0; attempt < ESCALATE_ATTEMPTS; attempt++) {
    const t = await deps.repo.getTicket(ticketId);
    if (!t || !from.includes(t.status)) return false;
    // Safeguarding is always P0, whichever step escalates it (e.g. no person found in the photo).
    const q = t.safeguarding || t.reporterFlaggedChild ? 'P0' : queue;
    const team = [...new Set([...(t.team ?? []), ...(t.firstAcceptorId ? [t.firstAcceptorId] : [])])];
    const updated = await deps.repo.transition({
      ticketId,
      from: [t.status],
      expectedVersion: t.version,
      to: 'escalated',
      set: { queue: q, escalationReason: reason, ...extra },
      remove: ['taskToken', 'firstAcceptorId', 'team', 'supplyHold', 'nightRun'],
      releaseVolunteers: team,
      event: { ...SYSTEM, reasonCode: reason },
      nowMs: deps.clock.now(),
    });
    if (updated) {
      // Only after the status change succeeded: return any held supply to stock.
      await deps.repo.releaseHold(ticketId);
      log.warn('ticket escalated', { ticketId, reason });
      await alertCoordinators(deps, q, ticketId, reason);
      return true;
    }
  }
  throw new StepError('CONCURRENT_UPDATE');
}

/**
 * Step 1. Blur faces and people BEFORE anything else reads the image, write the blurred
 * copy, then delete the raw image in code. If blurring fails, stop and escalate:
 * the raw image stays quarantined (1-day lifecycle) and is shown to nobody.
 */
export async function blurStep(deps: Deps, ticketId: string): Promise<StepResult> {
  const t = await mustGet(deps, ticketId);
  if (t.blurredImageKey) return { next: t.status === 'received' ? 'continue' : 'stop' };
  if (!t.rawImageKey) throw new StepError('BLUR_FAILED');

  let result;
  try {
    const raw = await deps.images.get(t.rawImageKey);
    const { faces, people } = await deps.detector.detect(raw);
    const { blurImage } = await import('./blur.js'); // loaded lazily: only the blur function pays for jimp
    // Tray photos: blur anyone in shot, but a photo with nobody in it is not suspicious.
    result = await blurImage(raw, [...faces, ...people], { wholeFrameIfNone: !t.food });
  } catch {
    throw new StepError('BLUR_FAILED');
  }

  const key = blurredKey(ticketId);
  await deps.images.put(key, result.jpeg, 'image/jpeg');
  await deps.images.delete(t.rawImageKey);
  const now = deps.clock.now();
  const updated = await deps.repo.updateIfVersion(
    ticketId,
    t.version,
    { blurredImageKey: key, blurDetections: result.regions },
    now,
    ['rawImageKey'],
  );
  if (!updated) throw new StepError('CONCURRENT_UPDATE');

  if (result.fullFrame) {
    // Nothing detected: we cannot tell a miss from an empty scene. Whole frame was pixelated; a human decides.
    await escalate(deps, ticketId, 'NO_PERSON_DETECTED', 'P2', ['received']);
    return { next: 'stop' };
  }
  return { next: 'continue' };
}

/**
 * Step 2. Bedrock sees only the blurred image and only extracts. Output is validated
 * against the schema and clamped. Code decides the route. Invalid output goes to a coordinator.
 */
export async function triageStep(deps: Deps, ticketId: string): Promise<StepResult> {
  const t = await mustGet(deps, ticketId);
  if (t.status !== 'received') return { next: t.status === 'triaged' ? 'continue' : 'stop' };
  if (!t.blurredImageKey) throw new StepError('NO_BLURRED_IMAGE');
  if (t.food) return foodCheckStep(deps, t);

  let text: string;
  try {
    text = await deps.triageModel.extract(await deps.images.get(t.blurredImageKey));
  } catch {
    throw new StepError('TRIAGE_UNAVAILABLE');
  }

  const clean = validateTriage(parseModelJson(text));
  if (!clean) {
    await escalate(deps, ticketId, 'TRIAGE_INVALID', 'P2', ['received']);
    return { next: 'stop' };
  }

  const route = decideRoute(clean, t.reporterFlaggedChild || t.safeguarding);
  if (route.kind === 'coordinator') {
    await escalate(deps, ticketId, route.reason, route.queue, ['received'], {
      triage: clean,
      safeguarding: t.safeguarding || route.reason === 'SAFEGUARDING',
    });
    return { next: 'stop' };
  }

  const updated = await deps.repo.transition({
    ticketId,
    from: ['received'],
    expectedVersion: t.version,
    to: 'triaged',
    set: {
      triage: clean,
      urgency: route.urgency,
      baseConfidence: route.confidence,
      priority: priorityScore(route.urgency, t.reportCount),
    },
    event: { ...SYSTEM, reasonCode: 'TRIAGED' },
    nowMs: deps.clock.now(),
  });
  if (!updated) throw new StepError('CONCURRENT_UPDATE');
  return { next: 'continue' };
}

/**
 * Step 2 for a food run: no model, only code. The listing was validated at intake; here the
 * tray photo exists (blurred) and the food is re-checked against the time limit, because the
 * workflow may have waited. Food past its limit is never dispatched.
 */
async function foodCheckStep(deps: Deps, t: Ticket): Promise<StepResult> {
  const now = deps.clock.now();
  if (now >= t.food!.safeUntil) {
    await escalate(deps, t.ticketId, 'FOOD_TOO_OLD', 'P2', ['received']);
    return { next: 'stop' };
  }
  const updated = await deps.repo.transition({
    ticketId: t.ticketId,
    from: ['received'],
    expectedVersion: t.version,
    to: 'triaged',
    set: { urgency: 2, priority: priorityScore(2, 1) },
    event: { ...SYSTEM, reasonCode: 'FOOD_CHECKED' },
    nowMs: now,
  });
  if (!updated) throw new StepError('CONCURRENT_UPDATE');
  return { next: 'continue' };
}

/**
 * Step 3. Deterministic eligibility, distance ranking, and a conditional-write hold.
 * Stale tickets are never dispatched.
 */
export async function matchStep(deps: Deps, ticketId: string): Promise<StepResult> {
  const t = await mustGet(deps, ticketId);
  if (t.status === 'matching') return { next: 'continue' };
  if (t.status !== 'triaged') return { next: 'stop' };
  if (t.safeguarding) {
    await escalate(deps, ticketId, 'SAFEGUARDING', 'P0', ['triaged']);
    return { next: 'stop' };
  }
  const now = deps.clock.now();

  const f = ticketFreshness(t, now);
  if (f.stale && t.food) {
    await escalate(deps, ticketId, 'FOOD_TOO_OLD', 'P2', ['triaged']);
    return { next: 'stop' };
  }
  if (f.stale) {
    await deps.repo.transition({
      ticketId,
      from: ['triaged'],
      to: 'stale',
      event: { ...SYSTEM, reasonCode: 'STALE' },
      nowMs: now,
    });
    return { next: 'stop' };
  }

  const headcount = t.food ? t.food.portions : (t.triage?.headcount ?? 1);
  const food = t.food && {
    packaging: t.food.packaging,
    portions: t.food.portions,
    cookedAt: t.food.cookedAt,
    maxMinutesSinceCooked: deps.config.food.maxMinutesSinceCooked,
  };
  // Only the 3x3 block of zones around the ticket (>= 19.5 km each way, more than MAX_MATCH_KM),
  // and only stock the index says is dispatchable. rankSupply re-checks eligibility in code.
  const nearby = await deps.repo.listSupplyInZones(zonesAround(t.lat, t.lng), { dispatchableAt: now });
  // Code checks the hard stock facts first; Cedar policies then decide (both must allow).
  const prefiltered = rankSupply(nearby, { lat: t.lat, lng: t.lng, headcount, food }, now);
  let decisions: boolean[];
  try {
    decisions = await deps.policy.allowed(
      { ticketId, headcount, safeguarding: t.safeguarding, nightRun: false, food },
      prefiltered,
      now,
    );
  } catch {
    throw new StepError('POLICY_UNAVAILABLE'); // fail closed: a coordinator decides instead
  }
  const allowed = prefiltered.filter((_, i) => decisions[i] === true);
  // Amazon Location orders what Cedar allowed: beds first, then by road travel time.
  const ranked = await rankByTravel(deps.routes, t, allowed, (reason) => log.warn('ranking by straight line', { ticketId, reason }));
  const holdExpires = now + deps.config.acceptWaitMs + 5 * 60_000;

  for (const c of ranked) {
    if (!(await deps.repo.holdSupply(c.item.itemId, ticketId, c.quantity, holdExpires))) continue;
    const night = isNightRun(now, now + runMs(c.leg.seconds));
    const updated = await deps.repo.transition({
      ticketId,
      from: ['triaged'],
      expectedVersion: t.version,
      to: 'matching',
      set: {
        nightRun: night,
        supplyHold: {
          itemId: c.item.itemId,
          type: c.item.type,
          name: c.item.name,
          quantity: c.quantity,
          lat: c.item.lat,
          lng: c.item.lng,
          needsReconfirm: c.needsReconfirm,
        },
      },
      event: { ...SYSTEM, reasonCode: night ? 'MATCHED_NIGHT' : 'MATCHED' },
      nowMs: now,
    });
    if (!updated) {
      await deps.repo.releaseHold(ticketId);
      throw new StepError('CONCURRENT_UPDATE');
    }
    return { next: 'continue' };
  }

  await escalate(deps, ticketId, t.food ? 'NO_MEAL_POINT' : 'NO_SUPPLY', 'P2', ['triaged']);
  return { next: 'stop' };
}

/**
 * Step 4 (waitForTaskToken). The raw token is stored on the ticket and never placed in
 * a notification. The closest volunteers get a wake-up ping (wave 1) and see the ticket in
 * their in-app list.
 */
export async function awaitAcceptStep(deps: Deps, ticketId: string, taskToken: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const t = await mustGet(deps, ticketId);
    if (t.status !== 'matching') throw new StepError('NOT_MATCHING');
    const updated = await deps.repo.updateIfVersion(ticketId, t.version, { taskToken }, deps.clock.now());
    if (updated) {
      // Wave 1: the closest free volunteers only. The wave timer sends the next one.
      await sendWave(deps, ticketId, 1);
      return;
    }
  }
  throw new StepError('CONCURRENT_UPDATE');
}

/** Step Functions catch-all and wait timeout. */
export async function escalateStep(deps: Deps, ticketId: string, errorName: string | undefined): Promise<void> {
  const reason =
    errorName === 'States.Timeout' || errorName === 'States.HeartbeatTimeout' ? 'NO_TEAM_IN_TIME' : (errorName ?? 'WORKFLOW_ERROR');
  // Keep only our own reason codes (UPPER_SNAKE, thrown as StepError). Anything else, such as a
  // JS error type ("TypeError") or an AWS one ("Lambda.ServiceException"), is an unexpected failure.
  const safeReason = /^[A-Z][A-Z0-9_]{1,39}$/.test(reason) ? reason : 'WORKFLOW_ERROR';
  await escalate(deps, ticketId, safeReason, 'P2');
}

/** Supply holds expire and release if the team drops out or never moves. Idempotent. */
export async function sweepExpiredHolds(deps: Deps): Promise<number> {
  const now = deps.clock.now();
  let n = 0;
  for (const h of await deps.repo.listExpiredHolds(now)) {
    const t = await deps.repo.getTicket(h.ticketId);
    if (t?.status === 'awaiting_handoff') {
      await deps.repo.extendHold(h.ticketId, now + 30 * 60_000);
      continue;
    }
    const escalated =
      t &&
      (await escalate(deps, h.ticketId, 'HOLD_EXPIRED', 'P2', ['matching', 'pending_second_accept', 'assigned', 'en_route']));
    if (!escalated) await deps.repo.releaseHold(h.ticketId);
    n++;
  }
  return n;
}
