/**
 * Donors (caterers) list surplus food. Each listing becomes a food run: the same workflow as a
 * report (blur the tray photo, check, match, waves, accept, verified handoff), but matched to a
 * meal point instead of a person. Donors see only their own listings and three states.
 */
import { geohash, COARSE_PRECISION, ZONE_PRECISION } from '../lib/geo.js';
import { validateListing } from '../lib/food.js';
import { log } from '../lib/log.js';
import { pseudonymize } from '../lib/handoffCode.js';
import { toReporterState } from '../lib/states.js';
import { requireGroup, type Principal } from './auth.js';
import { HttpError } from './errors.js';
import type { Deps, Ticket, Volunteer } from './ports.js';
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

/** Presigned upload for the photo of the packed trays (with the thermometer reading in shot). */
export async function requestListingUpload(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  await approvedDonor(deps, p);
  const id = listingId(body.listingId);
  const upload = await deps.images.presignUpload(rawKey(id), deps.config.maxUploadBytes);
  return { upload, serverNow: deps.clock.now() };
}

/**
 * Post a listing. Unsafe food (too old, in the temperature danger zone) is refused here and
 * never becomes a run. No dispatch without the tray photo: if it was not uploaded, the blur
 * step fails and the run goes to a coordinator.
 */
export async function createListing(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  return postListing(deps, await approvedDonor(deps, p), listingId(body.listingId), body);
}

/** Shared by the app and WhatsApp: the caller has already checked `donor` is an approved donor. */
export async function postListing(deps: Deps, donor: Volunteer, id: string, body: Record<string, unknown>) {
  const now = deps.clock.now();
  const res = validateListing(body, now, deps.config.food);
  if (!res.ok) throw new HttpError(422, res.reason);
  const { lat, lng, ...food } = res.value;

  const existing = await deps.repo.getTicket(id);
  if (existing) {
    if (existing.donorId !== donor.volunteerId) throw new HttpError(409, 'LISTING_EXISTS');
    if (existing.status === 'received') await deps.workflow.start(id, 0, false); // replay: make sure it started
    return { listingId: id };
  }

  const ticket: Ticket = {
    ticketId: id,
    status: 'received',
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
    toState: 'received',
    reasonCode: 'FOOD_LISTED',
  });
  if (!created) throw new HttpError(409, 'LISTING_EXISTS');
  await deps.workflow.start(id, 0, false);
  log.info('food listed', { ticketId: id, packaging: food.packaging, portions: food.portions });
  return { listingId: id };
}

/** A donor's own listings: what they listed and three states. No team, no destination, no map. */
export async function listDonorListings(deps: Deps, p: Principal | undefined) {
  const donor = await approvedDonor(deps, p);
  const now = deps.clock.now();
  return (await deps.repo.listDonorListings(donor.volunteerId, DONOR_LIST_LIMIT)).map((t) => {
    const state = toReporterState(t.status);
    const notSent = t.status === 'escalated' || (state === 'Received' && t.food !== undefined && now >= t.food.safeUntil);
    // Proof (from Aashray v3): the meal point's one-time code closed it. Only the fact and time, never the place.
    const delivered = t.closeReason === 'HANDOFF_CONFIRMED';
    return {
      listingId: t.ticketId,
      packaging: t.food?.packaging,
      portions: t.food?.portions,
      createdAt: t.createdAt,
      state,
      deliveredAt: delivered ? t.updatedAt : null,
      message: delivered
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
