/**
 * Donors (caterers) list surplus food. Each listing becomes a food run: the same workflow as a
 * report (blur the tray photo, check, match, waves, accept, verified handoff), but matched to a
 * meal point instead of a person. Donors see only their own listings and three states.
 */
import { cellCentre, geohash, COARSE_PRECISION, ZONE_PRECISION } from '../lib/geo.js';
import { PICKUP_WINDOW_MS, validateListing } from '../lib/food.js';
import { log } from '../lib/log.js';
import { pseudonymize } from '../lib/handoffCode.js';
import { isNightRun } from '../lib/nightRule.js';
import { toReporterState } from '../lib/states.js';
import { requireGroup, type Principal } from './auth.js';
import { HttpError } from './errors.js';
import type { Deps, Ticket, Volunteer } from './ports.js';
import { rankForTicket } from './rank.js';
import { rawKey } from './report.js';

/** Indian mobile numbers in E.164. */
export const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const DONOR_LIST_LIMIT = 50;

function listingId(v: unknown): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, 'INVALID_LISTING_ID');
  return v;
}

/** Approval gates listing, as it gates volunteers. Enforced here, not in the UI. */
async function approvedDonor(deps: Deps, p: Principal | undefined): Promise<Volunteer> {
  const who = requireGroup(p, 'donor');
  const d = await deps.repo.getVolunteer(who.userId);
  if (!d || d.kind !== 'donor' || !d.approved) throw new HttpError(403, 'NOT_APPROVED');
  return d;
}

/** Hash of a WhatsApp number, as stored on the donor and computed for each inbound message. */
export const phoneHash = (pepper: string, e164: string) => pseudonymize(pepper, `phone:${e164}`);

/**
 * Register as a donor. An optional Indian mobile number (+91...) lets the donor list by WhatsApp;
 * only its keyed hash is stored. It can be set once; a coordinator approves the donor either way.
 */
export async function registerDonor(deps: Deps, p: Principal | undefined, body: Record<string, unknown> = {}) {
  const who = requireGroup(p, 'donor');
  const phone = typeof body.whatsapp === 'string' ? body.whatsapp.replace(/[\s-]/g, '') : undefined;
  if (phone !== undefined && phone !== '' && !INDIAN_MOBILE.test(phone)) throw new HttpError(400, 'INVALID_PHONE');
  const d = await deps.repo.registerVolunteer({
    volunteerId: who.userId,
    displayName: (who.displayName ?? 'Donor').slice(0, 40),
    approved: false,
    verified: false,
    kind: 'donor',
  });
  if (d.kind !== 'donor') throw new HttpError(409, 'ALREADY_A_VOLUNTEER');
  if (phone && !(await deps.repo.setDonorPhone(who.userId, phoneHash(deps.config.pepper, phone)))) throw new HttpError(409, 'PHONE_ALREADY_SET');
  return { approved: d.approved, whatsapp: !!(phone || d.phoneHash) };
}

export async function getDonorMe(deps: Deps, p: Principal | undefined) {
  const who = requireGroup(p, 'donor');
  const d = await deps.repo.getVolunteer(who.userId);
  if (!d || d.kind !== 'donor') return { registered: false };
  return { registered: true, approved: d.approved, whatsapp: !!d.phoneHash };
}

/** Presigned upload for the photo of the packed trays. */
export async function requestListingUpload(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  await approvedDonor(deps, p);
  const id = listingId(body.listingId);
  const upload = await deps.images.presignUpload(rawKey(id), deps.config.maxUploadBytes);
  return { upload, serverNow: deps.clock.now() };
}

/**
 * Post a listing. With `readyAt` it is a booking: coordinators see it on the map, nothing is
 * dispatched until the donor marks it ready (with the tray photo), and it closes by itself if
 * that never happens. No dispatch without the tray photo: if it was not uploaded, the blur step
 * fails and the run goes to a coordinator.
 */
export async function createListing(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  return postListing(deps, await approvedDonor(deps, p), listingId(body.listingId), body);
}

/** Shared by the app and WhatsApp: the caller has already checked `donor` is an approved donor. */
export async function postListing(deps: Deps, donor: Volunteer, id: string, body: Record<string, unknown>) {
  const now = deps.clock.now();
  const res = validateListing(body, now);
  if (!res.ok) throw new HttpError(422, res.reason);
  const { lat, lng, ...food } = res.value;

  const existing = await deps.repo.getTicket(id);
  if (existing) {
    if (existing.donorId !== donor.volunteerId) throw new HttpError(409, 'LISTING_EXISTS');
    if (existing.status === 'received') await deps.workflow.start(id, 0, false); // replay: make sure it started
    if (existing.status === 'booked') await armBooking(deps, existing); // replay: make sure it can expire
    return listed(existing);
  }
  const booked = body.readyAt !== undefined;
  // Timer before the booking: if it cannot be written there is no booking; a timer with no booking is a no-op.
  if (booked) await deps.timers.set(bookingTimerName(id), food.safeUntil, { kind: 'booking_expiry', ticketId: id });

  const ticket: Ticket = {
    ticketId: id,
    status: booked ? 'booked' : 'received',
    version: 0,
    lat,
    lng,
    geohash7: geohash(lat, lng, 7),
    geohash6: geohash(lat, lng, COARSE_PRECISION),
    openZone: geohash(lat, lng, ZONE_PRECISION),
    rawImageKey: rawKey(id),
    baseConfidence: 'high',
    capturedAt: now,
    lastConfirmedAt: now,
    createdAt: now,
    updatedAt: now,
    reportCount: 1,
    priority: 0,
    reporterFlaggedChild: false,
    safeguarding: false,
    dispatchAttempt: 0,
    food: { ...food, donorId: donor.volunteerId },
    donorId: donor.volunteerId,
  };
  const created = await deps.repo.createFoodRun(ticket, {
    ticketId: id,
    timestamp: now,
    actorRole: 'donor',
    actorPseudoId: pseudonymize(deps.config.pepper, donor.volunteerId),
    fromState: 'none',
    toState: ticket.status,
    reasonCode: booked ? 'FOOD_BOOKED' : 'FOOD_LISTED',
  });
  if (!created) throw new HttpError(409, 'LISTING_EXISTS');
  if (!booked) await deps.workflow.start(id, 0, false);
  log.info(booked ? 'food booked' : 'food listed', { ticketId: id, count: food.portions });
  return listed(booked ? ((await holdMealPoint(deps, ticket, now)) ?? ticket) : ticket);
}

export const bookingTimerName = (id: string) => `book-${id}`;

/** The night rule is applied at dispatch; telling the donor up front avoids a surprise. */
const listed = (t: Ticket) => ({
  listingId: t.ticketId,
  ...(t.status === 'booked' && t.food && { readyAt: t.food.readyAt, nightPickup: isNightRun(t.food.readyAt, t.food.readyAt), mealPointHeld: !!t.supplyHold }),
});

/**
 * Hold space at the best meal point for a booking until its deadline, with the same ranking as
 * matching (code, Cedar, travel). No place now is not an error: matching tries again when it is ready.
 */
async function holdMealPoint(deps: Deps, t: Ticket, now: number): Promise<Ticket | undefined> {
  let ranked: Awaited<ReturnType<typeof rankForTicket>>;
  try {
    ranked = await rankForTicket(deps, t, now);
  } catch (e) {
    log.warn('booking hold skipped', { ticketId: t.ticketId, reason: (e as Error).message });
    return undefined;
  }
  for (const c of ranked) {
    if (!(await deps.repo.holdSupply(c.item.itemId, t.ticketId, c.quantity, t.food!.safeUntil))) continue;
    const supplyHold = { itemId: c.item.itemId, type: c.item.type, name: c.item.name, quantity: c.quantity, lat: c.item.lat, lng: c.item.lng, needsReconfirm: c.needsReconfirm };
    const updated = await deps.repo.updateIfVersion(t.ticketId, t.version, { supplyHold }, now);
    if (updated) return updated;
    await deps.repo.releaseHold(t.ticketId); // the booking moved on meanwhile (ready or expired)
    return undefined;
  }
  return undefined;
}

/** The booked food is ready: the tray photo is uploaded. The pickup window starts now. */
export async function markReady(deps: Deps, p: Principal | undefined, id: string) {
  const donor = await approvedDonor(deps, p);
  const t = await deps.repo.getTicket(id);
  if (!t || t.donorId !== donor.volunteerId || !t.food) throw new HttpError(404, 'NOT_FOUND');
  const now = deps.clock.now();
  if (t.status === 'booked') {
    // Give the booking's held space back first, while it is still booked: no other hold for this ticket
    // can exist yet, and matching (next) takes the best place again, almost always the same one.
    // shortcut: another run could take that space in the moment between, when that matters hold through.
    await deps.repo.releaseHold(id);
    const moved = await deps.repo.transition({
      ticketId: id,
      from: ['booked'],
      expectedVersion: t.version,
      to: 'received',
      set: { food: { ...t.food, readyAt: now, safeUntil: now + PICKUP_WINDOW_MS }, capturedAt: now, lastConfirmedAt: now },
      remove: ['supplyHold'],
      event: { actorRole: 'donor', actorPseudoId: pseudonymize(deps.config.pepper, donor.volunteerId), reasonCode: 'FOOD_READY' },
      nowMs: now,
    });
    if (!moved) return markReady(deps, p, id); // raced with expiry or a double tap: decide on the new state
  } else if (t.closeReason === 'BOOKING_EXPIRED') throw new HttpError(409, 'NOT_BOOKED');
  else if (t.status !== 'received') return { listingId: id }; // a replay after the run moved on
  await deps.workflow.start(id, 0, false); // idempotent: a replay of a ready listing only makes sure it started
  await deps.timers.clear(bookingTimerName(id));
  return { listingId: id };
}

/** Timer: a booking nobody marked ready closes; its photo (if any) is deleted unread. */
const armBooking = (deps: Deps, t: Ticket) => deps.timers.set(bookingTimerName(t.ticketId), t.food!.safeUntil, { kind: 'booking_expiry', ticketId: t.ticketId });

export async function expireBooking(deps: Deps, id: string) {
  const t = await deps.repo.getTicket(id);
  if (!t) return; // its booking was never written
  const c = cellCentre(t.geohash6); // the food never moved: keep only the ~1.2 km cell, not the caterer's exact spot
  const closed = await deps.repo.transition({
    ticketId: id,
    from: ['booked'],
    to: 'closed_by_coordinator',
    set: { closeReason: 'BOOKING_EXPIRED', lat: c.lat, lng: c.lng, geohash7: geohash(c.lat, c.lng, 7) },
    event: { actorRole: 'system', actorPseudoId: 'system', reasonCode: 'BOOKING_EXPIRED' },
    nowMs: deps.clock.now(),
  });
  if (closed) await Promise.all([deps.images.delete(rawKey(id)), deps.repo.releaseHold(id)]);
}

/** A donor's own listings: what they listed and three states. No team, no destination, no map. */
export async function listDonorListings(deps: Deps, p: Principal | undefined) {
  const donor = await approvedDonor(deps, p);
  const now = deps.clock.now();
  return (await deps.repo.listDonorListings(donor.volunteerId, DONOR_LIST_LIMIT)).map((t) => {
    const state = toReporterState(t.status);
    const booked = t.status === 'booked';
    const notSent = t.status === 'escalated' || (state === 'Received' && t.food !== undefined && now >= t.food.safeUntil);
    // Proof (from Aashray v3): the meal point's one-time code closed it. Only the fact and time, never the place.
    const delivered = t.closeReason === 'HANDOFF_CONFIRMED';
    return {
      listingId: t.ticketId,
      packaging: t.food?.packaging,
      portions: t.food?.portions,
      createdAt: t.createdAt,
      state,
      readyAt: t.food?.readyAt ?? null,
      booked,
      mealPointHeld: booked && !!t.supplyHold,
      // Food ready moved it but the run did not start (a transient failure): let the donor send it again.
      retryReady: t.status === 'received',
      deliveredAt: delivered ? t.updatedAt : null,
      message: booked
        ? `Booked.${t.supplyHold ? ' Space is held at a meal point.' : ' No meal point has space right now; we try again when it is ready.'} When the food is packed, add the tray photo and tap Food ready. Nothing is sent before that.`
        : t.closeReason === 'BOOKING_EXPIRED'
        ? 'This booking closed because it was never marked ready.'
        : delivered
        ? 'Delivered. The meal point confirmed it received the food with its one-time code.'
        : notSent
        ? 'A coordinator is looking at this listing. Keep the food safe or discard it if it passes its limit.'
        : state === 'Received'
          ? 'Looking for a volunteer and a place that can serve it.'
          : state === 'Assigned'
            ? 'A volunteer is on the way to pick it up.'
            : 'Closed. Thank you for sharing food.',
    };
  });
}
