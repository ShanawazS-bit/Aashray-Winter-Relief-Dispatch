import { randomUUID } from 'node:crypto';
import { ticketFreshness } from './fresh.js';
import { cellCentre, haversineKm, isGeohash, isValidLatLng, NEAR_PRECISION, ZONE_PRECISION, zonesAroundCell } from '../lib/geo.js';
import { checkCode, generateCode, hashCode, newStoredCode, pseudonymize } from '../lib/handoffCode.js';
import { canCarry, mealPointId, needsVehicle } from '../lib/food.js';
import { decideAccept, estimateRunMs, isNightRun } from '../lib/nightRule.js';
import { ON_RUN_STATES, type TicketState } from '../lib/states.js';
import { requireGroup, type Principal } from './auth.js';
import { closeTicket } from './close.js';
import { HttpError } from './errors.js';
import { clearNoMovementTimer, startNoMovementTimer } from './dispatch.js';
import { escalate } from './pipeline.js';
import type { Deps, Ticket, Volunteer } from './ports.js';

const OPEN: TicketState[] = ['matching', 'pending_second_accept'];
const ON_RUN = ON_RUN_STATES;
export const MAX_CODES_PER_TICKET = 3;
/** Inbox radius around the volunteer's coarse cell, and the most previews returned. */
export const INBOX_RADIUS_KM = 20;
export const INBOX_LIMIT = 50;

/** Coordinator approval gates EVERYTHING a volunteer can see. Enforced here, not in the UI. */
type RunVolunteer = Volunteer & { kind: 'volunteer' | 'partner_vehicle' };

async function approvedVolunteer(deps: Deps, p: Principal | undefined): Promise<RunVolunteer> {
  const who = requireGroup(p, 'volunteer');
  const v = await deps.repo.getVolunteer(who.userId);
  if (!v || !v.approved || v.kind === 'donor') throw new HttpError(403, 'NOT_APPROVED');
  return v as RunVolunteer;
}

const actor = (deps: Deps, id: string) => ({ actorRole: 'volunteer' as const, actorPseudoId: pseudonymize(deps.config.pepper, id) });

function onTeam(t: Ticket, id: string) {
  return (t.team ?? []).includes(id);
}

/** A shelter transfer, and any food delivery, closes only with the caretaker's code. */
const needsHandoffCode = (t: Ticket) => t.supplyHold?.type === 'shelter_bed' || t.supplyHold?.type === 'meal_point';

function isStale(deps: Deps, t: Ticket) {
  return ticketFreshness(t, deps.clock.now());
}

/** Preview for unassigned volunteers: coarse area only, no exact location, no image. */
function preview(deps: Deps, t: Ticket, me: string) {
  const f = isStale(deps, t);
  const now = deps.clock.now();
  return {
    // Food run: what to carry and how long the food stays within its limit. No donor identity.
    food: t.food
      ? {
          packaging: t.food.packaging,
          portions: t.food.portions,
          vehicleRequired: needsVehicle(t.food.packaging),
          minutesLeft: Math.max(0, Math.floor((t.food.safeUntil - now) / 60_000)),
        }
      : null,
    ticketId: t.ticketId,
    status: t.status,
    area: t.geohash6,
    headcount: t.triage?.headcount ?? null,
    urgency: t.urgency ?? null,
    confidence: f.confidence,
    ageMinutes: Math.floor(f.ageMs / 60_000),
    supplyType: t.supplyHold?.type ?? null,
    destinationName: t.supplyHold?.name ?? null,
    night: t.nightRun === true,
    waitingForSecond: t.status === 'pending_second_accept',
    iAmFirstAcceptor: t.firstAcceptorId === me,
  };
}

export async function registerVolunteer(deps: Deps, p: Principal | undefined) {
  const who = requireGroup(p, 'volunteer');
  const v = await deps.repo.registerVolunteer({
    volunteerId: who.userId,
    displayName: (who.displayName ?? 'Volunteer').slice(0, 40),
    approved: false,
    verified: false,
    kind: 'volunteer',
  });
  return { approved: v.approved, verified: v.verified, kind: v.kind };
}

export async function getMe(deps: Deps, p: Principal | undefined) {
  const who = requireGroup(p, 'volunteer');
  const v = await deps.repo.getVolunteer(who.userId);
  if (!v) return { registered: false };
  const b = v.buddyId ? await deps.repo.getVolunteer(v.buddyId) : undefined;
  return {
    registered: true,
    approved: v.approved,
    verified: v.verified,
    kind: v.kind,
    activeTicketId: v.activeTicketId ?? null,
    // Only the partner's display name and vetting: never their id or contact details.
    buddy: b && b.buddyId === v.volunteerId ? { displayName: b.displayName, verified: b.verified } : null,
  };
}

/**
 * Open tickets near the volunteer. They send only a coarse geohash-5 cell (~4.9 km), never
 * their exact position; it is used for this query and not stored or logged. Reads only the
 * 3x3 block of zones around that cell from the sparse open-tickets index.
 */
/** Rough area for wave dispatch. One write per volunteer per few minutes at most, not per poll. */
export const AREA_REFRESH_MS = 5 * 60_000;
async function recordArea(deps: Deps, v: Volunteer, cell: string) {
  const now = deps.clock.now();
  if (v.areaCell === cell && now - (v.areaSeenAt ?? 0) < AREA_REFRESH_MS) return;
  await deps.repo.setVolunteerArea(v.volunteerId, cell, cell.slice(0, ZONE_PRECISION), now);
}

export async function listOpenTickets(deps: Deps, p: Principal | undefined, near: unknown) {
  const v = await approvedVolunteer(deps, p);
  if (!isGeohash(near, NEAR_PRECISION)) throw new HttpError(400, 'NEAR_REQUIRED');
  const me = cellCentre(near);
  await recordArea(deps, v, near);
  const tickets = await deps.repo.listOpenInCells(zonesAroundCell(near), OPEN);
  return tickets
    .filter((t) => !t.safeguarding && !isStale(deps, t).stale && (!t.nightRun || v.verified))
    .map((t) => ({ t, km: haversineKm(me, t) }))
    .filter(({ km }) => km <= INBOX_RADIUS_KM)
    .sort((a, b) => b.t.priority - a.t.priority || a.km - b.km)
    .slice(0, INBOX_LIMIT)
    .map(({ t, km }) => ({ ...preview(deps, t, v.volunteerId), distanceKm: Math.round(km) }));
}

/** Exact location and the blurred photo go ONLY to the assigned team. */
export async function getVolunteerTicket(deps: Deps, p: Principal | undefined, ticketId: string) {
  const v = await approvedVolunteer(deps, p);
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');
  if (ON_RUN.includes(t.status) && onTeam(t, v.volunteerId)) {
    return {
      ...preview(deps, t, v.volunteerId),
      assignedToMe: true,
      lat: t.lat,
      lng: t.lng,
      // Food run: lat/lng is the pickup, the destination is the meal point. Check the food at pickup.
      pickupName: t.food?.pickupName ?? null,
      landmarks: t.triage?.landmarks ?? [],
      teamSize: t.team?.length ?? 1,
      destination: t.supplyHold
        ? { name: t.supplyHold.name, type: t.supplyHold.type, lat: t.supplyHold.lat, lng: t.supplyHold.lng, quantity: t.supplyHold.quantity }
        : null,
      blurredImageUrl: t.blurredImageKey ? await deps.images.presignView(t.blurredImageKey) : null,
      requiresHandoffCode: needsHandoffCode(t),
    };
  }
  if (OPEN.includes(t.status) && !t.safeguarding && (!t.nightRun || v.verified)) {
    return { ...preview(deps, t, v.volunteerId), assignedToMe: false };
  }
  throw new HttpError(404, 'NOT_FOUND');
}

/**
 * Accept. Night rule is enforced here: two verified volunteers, or one verified partner
 * vehicle. The conditional transition (status + version) guarantees exactly one winner,
 * and only that winner calls SendTaskSuccess with the stored token.
 */
export async function acceptTicket(deps: Deps, p: Principal | undefined, ticketId: string) {
  const v = await approvedVolunteer(deps, p);
  if (v.activeTicketId && v.activeTicketId !== ticketId) throw new HttpError(409, 'ALREADY_ON_A_RUN');
  const t = await deps.repo.getTicket(ticketId);
  if (!t || !OPEN.includes(t.status)) throw new HttpError(409, 'NOT_ACCEPTING');
  if (t.safeguarding) throw new HttpError(409, 'NOT_DISPATCHABLE');

  if (isStale(deps, t).stale) {
    await escalate(deps, ticketId, 'STALE', 'P2', OPEN);
    throw new HttpError(409, 'STALE');
  }

  const now = deps.clock.now();
  const distanceKm = t.supplyHold ? haversineKm(t, t.supplyHold) : 5;
  const night = t.nightRun === true || isNightRun(now, now + estimateRunMs(distanceKm));
  const buddy = await pairedBuddy(deps, v);
  // Bulk vessels: whoever opens the run (alone, as a pair, or the first of two at night) brings a
  // car or van. A second night volunteer joins the team that already has one.
  if (t.food && t.status === 'matching' && !canCarry(t.food.packaging, v.vehicleType) && !(buddy && canCarry(t.food.packaging, buddy.vehicleType))) {
    throw new HttpError(409, 'VEHICLE_REQUIRED');
  }
  const decision = decideAccept({
    night,
    current: t.status,
    firstAcceptorId: t.firstAcceptorId,
    acceptor: { volunteerId: v.volunteerId, kind: v.kind, verified: v.verified },
    buddy: buddy && { volunteerId: buddy.volunteerId, kind: buddy.kind, verified: buddy.verified },
  });
  if (decision.outcome === 'rejected') throw new HttpError(409, decision.reason);

  if (decision.outcome === 'pending_second_accept') {
    const updated = await deps.repo.transition({
      ticketId,
      from: ['matching'],
      expectedVersion: t.version,
      to: 'pending_second_accept',
      set: { firstAcceptorId: v.volunteerId, nightRun: true },
      claimVolunteers: [v.volunteerId],
      event: { ...actor(deps, v.volunteerId), reasonCode: 'FIRST_ACCEPT_NIGHT' },
      nowMs: now,
    });
    if (!updated) throw new HttpError(409, 'CONFLICT');
    return { status: 'pending_second_accept' as const };
  }

  const updated = await deps.repo.transition({
    ticketId,
    from: [t.status],
    expectedVersion: t.version,
    to: 'assigned',
    set: { team: decision.team, nightRun: night },
    remove: ['taskToken'],
    // One atomic write claims everyone joining now: the acceptor, plus their buddy for a pair.
    claimVolunteers: decision.team.filter((id) => id !== t.firstAcceptorId),
    event: {
      ...actor(deps, v.volunteerId),
      reasonCode: buddy ? 'PAIR_ACCEPT' : decision.team.length > 1 ? 'SECOND_ACCEPT' : night ? 'PARTNER_VEHICLE_ACCEPT' : 'ACCEPT',
    },
    nowMs: now,
  });
  if (!updated) throw new HttpError(409, 'CONFLICT');

  await deps.repo.extendHold(ticketId, now + estimateRunMs(distanceKm) + 60 * 60_000);
  await startNoMovementTimer(deps, updated);
  if (t.taskToken) await deps.workflow.sendSuccess(t.taskToken, { assigned: true });
  return { status: 'assigned' as const };
}

/** A team can drop out. Holds are released and the ticket goes back to a coordinator (or back to the open list). */
export async function withdrawFromTicket(deps: Deps, p: Principal | undefined, ticketId: string) {
  const v = await approvedVolunteer(deps, p);
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');

  if (t.status === 'pending_second_accept' && t.firstAcceptorId === v.volunteerId) {
    const updated = await deps.repo.transition({
      ticketId,
      from: ['pending_second_accept'],
      expectedVersion: t.version,
      to: 'matching',
      remove: ['firstAcceptorId'],
      releaseVolunteers: [v.volunteerId],
      event: { ...actor(deps, v.volunteerId), reasonCode: 'FIRST_ACCEPTOR_WITHDREW' },
      nowMs: deps.clock.now(),
    });
    if (!updated) throw new HttpError(409, 'CONFLICT');
    return { status: 'matching' };
  }
  if (ON_RUN.includes(t.status) && onTeam(t, v.volunteerId)) {
    await escalate(deps, ticketId, 'TEAM_WITHDREW', 'P2', ON_RUN);
    return { status: 'released' };
  }
  throw new HttpError(409, 'NOT_ON_TEAM');
}

export async function progressTicket(deps: Deps, p: Principal | undefined, ticketId: string, body: Record<string, unknown>) {
  const v = await approvedVolunteer(deps, p);
  const to = body.to;
  if (to !== 'en_route' && to !== 'awaiting_handoff') throw new HttpError(400, 'INVALID_STATE');
  const t = await deps.repo.getTicket(ticketId);
  if (!t || !onTeam(t, v.volunteerId)) throw new HttpError(404, 'NOT_FOUND');
  const from: TicketState[] = to === 'en_route' ? ['assigned'] : ['assigned', 'en_route'];
  const updated = await deps.repo.transition({
    ticketId,
    from,
    expectedVersion: t.version,
    to,
    event: { ...actor(deps, v.volunteerId), reasonCode: to.toUpperCase() },
    nowMs: deps.clock.now(),
  });
  if (!updated) throw new HttpError(409, 'CONFLICT');
  await clearNoMovementTimer(deps, t); // the team is moving
  return { status: to };
}

/** Writes at most this often per ticket: the phone sends about every 30 s. */
export const POSITION_MIN_GAP_MS = 10_000;

/**
 * The team's position on a run, so coordinators can see them on the way. Only while the sender is on
 * the team and on a run; scrubbed when the ticket closes. Never logged (exact coordinates).
 */
export async function reportPosition(deps: Deps, p: Principal | undefined, ticketId: string, body: Record<string, unknown>) {
  const v = await approvedVolunteer(deps, p);
  const { lat, lng } = body;
  if (!isValidLatLng(lat, lng)) throw new HttpError(400, 'INVALID_LOCATION');
  const t = await deps.repo.getTicket(ticketId);
  if (!t || !ON_RUN.includes(t.status) || !onTeam(t, v.volunteerId)) throw new HttpError(404, 'NOT_FOUND');
  const saved = await deps.repo.setTeamPosition(ticketId, v.volunteerId, lat, lng as number, deps.clock.now(), POSITION_MIN_GAP_MS);
  return { saved }; // false: sent again too soon (or the run just ended), nothing to do
}

export const dropoffPrefix = (ticketId: string) => `dropoff/${ticketId}/`;

export async function requestDropoffUpload(deps: Deps, p: Principal | undefined, ticketId: string) {
  const v = await approvedVolunteer(deps, p);
  const t = await deps.repo.getTicket(ticketId);
  if (!t || !ON_RUN.includes(t.status) || !onTeam(t, v.volunteerId)) throw new HttpError(404, 'NOT_FOUND');
  const key = `${dropoffPrefix(ticketId)}${randomUUID()}.jpg`;
  return { key, upload: await deps.images.presignUpload(key, deps.config.maxUploadBytes) };
}

/**
 * Close by the team. A shelter transfer closes as `helped` only with the volunteer's
 * drop-off photo AND the caretaker's code. "Declined help" and "not found" are valid
 * final states and need no proof: help is never forced on anyone.
 */
export async function closeByVolunteer(deps: Deps, p: Principal | undefined, ticketId: string, body: Record<string, unknown>) {
  const v = await approvedVolunteer(deps, p);
  const outcome = body.outcome;
  if (outcome !== 'helped' && outcome !== 'declined' && outcome !== 'not_found') throw new HttpError(400, 'INVALID_OUTCOME');
  let t = await deps.repo.getTicket(ticketId);
  if (!t || !ON_RUN.includes(t.status) || !onTeam(t, v.volunteerId)) throw new HttpError(404, 'NOT_FOUND');

  if (outcome === 'helped') {
    const photoKey = body.photoKey;
    if (typeof photoKey !== 'string' || !photoKey.startsWith(dropoffPrefix(ticketId)) || !(await deps.images.exists(photoKey))) {
      throw new HttpError(400, 'PHOTO_REQUIRED');
    }
    if (needsHandoffCode(t)) {
      const code = typeof body.code === 'string' ? body.code : '';
      const now = deps.clock.now();
      // Count the attempt FIRST (conditional on version), then judge it.
      if (!t.handoff) throw new HttpError(400, 'CODE_NOT_ISSUED');
      const result = checkCode(t.handoff, deps.config.pepper, ticketId, code, now);
      if (result === 'used' || result === 'locked' || result === 'expired') throw new HttpError(400, `CODE_${result.toUpperCase()}`);
      const counted = await deps.repo.updateIfVersion(ticketId, t.version, { handoff: { ...t.handoff, attempts: t.handoff.attempts + 1 } }, now);
      if (!counted) throw new HttpError(409, 'CONFLICT');
      if (result !== 'ok') throw new HttpError(400, 'CODE_WRONG');
      t = counted;
    }
    const closed = await closeTicket(deps, { ...t, dropoffPhotoKey: photoKey }, 'helped', { ...actor(deps, v.volunteerId), reasonCode: 'HANDOFF_CONFIRMED' }, { consumeSupply: true });
    if (!closed) throw new HttpError(409, 'CONFLICT');
    return { status: 'helped' };
  }

  const closed = await closeTicket(deps, t, outcome, { ...actor(deps, v.volunteerId), reasonCode: outcome.toUpperCase() }, { consumeSupply: false });
  if (!closed) throw new HttpError(409, 'CONFLICT');
  return { status: outcome };
}

// ---- Buddy teams (pre-paired at shift start) ----

export const MAX_BUDDY_JOIN_FAILS = 5;
/** A buddy pairing code is valid this long. */
export const BUDDY_INVITE_TTL_MS = 10 * 60_000;
const BUDDY_CODE_DIGITS = 6;
const buddyHash = (deps: Deps, code: string) => hashCode(deps.config.pepper, 'buddy-invite', code);

/** The partner, if the pairing is intact. A partner on a run blocks the pair from accepting. */
async function pairedBuddy(deps: Deps, v: Volunteer): Promise<RunVolunteer | undefined> {
  if (!v.buddyId) return undefined;
  const b = await deps.repo.getVolunteer(v.buddyId);
  if (!b || b.buddyId !== v.volunteerId || !b.approved || b.kind === 'donor') return undefined; // broken pairing: accept alone
  if (b.activeTicketId) throw new HttpError(409, 'BUDDY_BUSY');
  return b as RunVolunteer;
}

/** Create a 6-digit pairing code for a buddy to enter. Stored hashed; valid 10 minutes; single use. */
export async function buddyInvite(deps: Deps, p: Principal | undefined) {
  const v = await approvedVolunteer(deps, p);
  if (v.buddyId) throw new HttpError(409, 'ALREADY_PAIRED');
  if (v.activeTicketId) throw new HttpError(409, 'ALREADY_ON_A_RUN');
  const now = deps.clock.now();
  for (let i = 0; i < 5; i++) {
    const code = generateCode(BUDDY_CODE_DIGITS);
    if (await deps.repo.createBuddyInvite(v.volunteerId, buddyHash(deps, code), now, now + BUDDY_INVITE_TTL_MS)) {
      return { code, expiresInMinutes: BUDDY_INVITE_TTL_MS / 60_000 };
    }
  }
  throw new HttpError(503, 'TRY_AGAIN');
}

/** Enter a buddy's code. Five wrong codes lock pairing for this volunteer. */
export async function buddyJoin(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  const v = await approvedVolunteer(deps, p);
  if (v.buddyId) throw new HttpError(409, 'ALREADY_PAIRED');
  if ((v.buddyJoinFails ?? 0) >= MAX_BUDDY_JOIN_FAILS) throw new HttpError(429, 'TOO_MANY_ATTEMPTS');
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'INVALID_CODE');
  const now = deps.clock.now();
  const hash = buddyHash(deps, code);
  const invite = await deps.repo.getBuddyInvite(hash);
  if (!invite || invite.expiresAt <= now || invite.inviterId === v.volunteerId) {
    if (!(await deps.repo.countBuddyJoinFailure(v.volunteerId, MAX_BUDDY_JOIN_FAILS))) throw new HttpError(429, 'TOO_MANY_ATTEMPTS');
    throw new HttpError(400, 'CODE_WRONG');
  }
  if (!(await deps.repo.pairVolunteers(hash, invite.inviterId, v.volunteerId, now))) throw new HttpError(409, 'CANNOT_PAIR');
  const partner = await deps.repo.getVolunteer(invite.inviterId);
  return { paired: true, buddy: partner ? { displayName: partner.displayName, verified: partner.verified } : null };
}

/** End the pairing (not during a run). */
export async function buddyLeave(deps: Deps, p: Principal | undefined) {
  const v = await approvedVolunteer(deps, p);
  if (!v.buddyId) throw new HttpError(409, 'NOT_PAIRED');
  if (!(await deps.repo.unpairVolunteers(v.volunteerId, v.buddyId))) throw new HttpError(409, 'CANNOT_UNPAIR');
  return { paired: false };
}

// ---- Caretaker (shelter staff) ----

function requireCaretaker(p: Principal | undefined): Principal & { shelterId: string } {
  const who = requireGroup(p, 'caretaker');
  if (!who.shelterId) throw new HttpError(403, 'NO_SHELTER');
  return who as Principal & { shelterId: string };
}

/** Caretakers see incoming runs for their place only (people for a bed, food for its meal point), with no location data. */
export async function caretakerIncoming(deps: Deps, p: Principal | undefined) {
  const who = requireCaretaker(p);
  const [people, food] = await Promise.all([
    deps.repo.listByStatus(ON_RUN, { holdItemId: who.shelterId }),
    deps.repo.listByStatus(ON_RUN, { holdItemId: mealPointId(who.shelterId) }),
  ]);
  return [...people, ...food].map((t) => ({
    ticketId: t.ticketId,
    ref: t.ticketId.slice(0, 8),
    status: t.status,
    people: t.food ? 0 : (t.supplyHold?.quantity ?? 1),
    food: t.food ? { packaging: t.food.packaging, portions: t.food.portions } : null,
    codeIssued: !!t.handoff && !t.handoff.used,
  }));
}

/** Server-generated, single-use, expiring code, stored hashed. Plaintext returned exactly once. */
export async function caretakerIssueCode(deps: Deps, p: Principal | undefined, ticketId: string) {
  const who = requireCaretaker(p);
  const t = await deps.repo.getTicket(ticketId);
  const mine = t?.supplyHold && (t.supplyHold.itemId === who.shelterId || t.supplyHold.itemId === mealPointId(who.shelterId));
  if (!t || !ON_RUN.includes(t.status) || !mine) throw new HttpError(404, 'NOT_FOUND');
  if ((t.handoffCodesIssued ?? 0) >= MAX_CODES_PER_TICKET) throw new HttpError(429, 'TOO_MANY_CODES');
  const now = deps.clock.now();
  const code = generateCode(deps.config.handoffCodeDigits);
  const stored = newStoredCode(deps.config.pepper, ticketId, code, now);
  const updated = await deps.repo.updateIfVersion(ticketId, t.version, { handoff: stored, handoffCodesIssued: (t.handoffCodesIssued ?? 0) + 1 }, now);
  if (!updated) throw new HttpError(409, 'CONFLICT');
  return { code, expiresAt: stored.expiresAt };
}
