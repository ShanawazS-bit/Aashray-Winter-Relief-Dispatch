import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { route } from '../src/core/router.js';
import { canCarry, mealPointId, PICKUP_WINDOW_MS, validateListing } from '../src/lib/food.js';
import { isEligible, rankSupply, type SupplyItem } from '../src/lib/match.js';
import { geohash } from '../src/lib/geo.js';
import { onTimer } from '../src/core/dispatch.js';

const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const KAROL_BAGH = { lat: 23.3821, lng: 85.2915 };
const DONOR: Principal = { userId: 'donor-fake-1', groups: ['donor'] };
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });
const caretaker = (shelterId: string): Principal => ({ userId: `care-${shelterId}`, groups: ['caretaker'], shelterId });

let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;
const call = (method: string, path: string, body: Record<string, unknown>, p?: Principal) => route(d, { method, path, body, principal: p, headers: {} });

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0xc08040ff }).getBuffer('image/jpeg'));
});
function start(hour = 14) {
  clock = new ManualClock(ist(hour));
  d = makeMemoryDeps({ clock });
}
beforeEach(() => start());

const listingBody = (over: Record<string, unknown> = {}) => ({
  packaging: 'BULK_VESSELS',
  portions: 30,
  pickupName: '[FAKE] Ratu Road caterer, back door',
  ...KAROL_BAGH,
  ...over,
});

/** Donor uploads the tray photo and lists; the workflow runs to the wait for an accept. */
async function list(over: Record<string, unknown> = {}, opts: { photo?: boolean } = {}) {
  const listingId = randomUUID();
  expect((await call('POST', '/donor/listings/upload', { listingId }, DONOR)).status).toBe(200);
  if (opts.photo !== false) await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
  const res = await call('POST', '/donor/listings', { listingId, ...listingBody(over) }, DONOR);
  await d.workflow.lastRun;
  return { listingId, res };
}
const pinged = () => d.notifier.sent.flatMap((s) => s.volunteerIds);

describe('listing rules (pure)', () => {
  const now = ist(14);
  const body = (over: Record<string, unknown>) => ({ packaging: 'INDIVIDUAL_PACKS', portions: 10, pickupName: 'x', ...KAROL_BAGH, ...over });
  it('ready now: the pickup window starts now', () => {
    expect(validateListing(body({}), now)).toMatchObject({ ok: true, value: { readyAt: now, safeUntil: now + PICKUP_WINDOW_MS } });
  });
  it('ready later: 15 minutes to 24 hours ahead, and the window starts at the ready time', () => {
    const at = now + 3 * 3600_000;
    expect(validateListing(body({ readyAt: at }), now)).toMatchObject({ ok: true, value: { readyAt: at, safeUntil: at + PICKUP_WINDOW_MS } });
    for (const readyAt of [now, now + 14 * 60_000, now + 25 * 3600_000, 'tonight', Number.NaN]) {
      expect(validateListing(body({ readyAt }), now)).toEqual({ ok: false, reason: 'INVALID_READY_AT' });
    }
  });
  it('refuses missing or malformed fields', () => {
    for (const over of [{ packaging: 'TRAYS' }, { portions: 0 }, { portions: 2.5 }, { portions: 501 }, { pickupName: '' }, { lat: 200 }]) {
      expect(validateListing(body(over), now)).toEqual({ ok: false, reason: 'INVALID_LISTING' });
    }
  });
  it('packs go on anything; bulk vessels need a car or van', () => {
    for (const v of ['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN', undefined] as const) expect(canCarry('INDIVIDUAL_PACKS', v)).toBe(true);
    expect(['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN'].map((v) => canCarry('BULK_VESSELS', v as never))).toEqual([false, false, false, true, true]);
    expect(canCarry('BULK_VESSELS', undefined)).toBe(false);
  });
  it('a report never gets a meal point, and a food run gets nothing else', () => {
    const base = { itemId: 'x', name: '[FAKE] x', lat: 23.3302, lng: 85.3006, available: 50, lastConfirmed: now, fakeSeed: true as const, zone: 'tuhs' };
    const meal: SupplyItem = { ...base, type: 'meal_point', servesBulk: true };
    const bed: SupplyItem = { ...base, type: 'shelter_bed' };
    const food = { packaging: 'BULK_VESSELS' as const, portions: 10, safeUntil: now + PICKUP_WINDOW_MS };
    expect(isEligible(meal, { lat: 23.3302, lng: 85.3006, headcount: 1, distanceKm: 1, nowMs: now })).toBe(false);
    expect(isEligible(bed, { lat: 23.3302, lng: 85.3006, headcount: 10, distanceKm: 1, nowMs: now, food })).toBe(false);
    expect(rankSupply([meal, bed], { lat: 23.3302, lng: 85.3006, headcount: 10, food }, now).map((c) => c.item.type)).toEqual(['meal_point']);
  });
});

describe('donor role', () => {
  it('donors need coordinator approval before they can list', async () => {
    d.repo.volunteers.delete('donor-fake-1');
    expect((await call('POST', '/donor/register', {}, DONOR)).body).toEqual({ approved: false, whatsapp: false });
    expect((await call('POST', '/donor/listings/upload', { listingId: randomUUID() }, DONOR)).status).toBe(403);
    expect((await call('POST', '/coordinator/volunteers/donor-fake-1/approve', { verified: true, kind: 'partner_vehicle', vehicleType: 'VAN' }, COORD)).body).toMatchObject({
      kind: 'donor', // a donor stays a donor
      verified: false,
      vehicleType: 'NONE',
    });
    expect((await call('POST', '/donor/listings/upload', { listingId: randomUUID() }, DONOR)).status).toBe(200);
  });

  it('a donor can never see or take runs, and a volunteer cannot list food', async () => {
    const asVolunteer: Principal = { userId: 'donor-fake-1', groups: ['volunteer'] };
    expect((await call('GET', '/volunteer/tickets', {}, asVolunteer)).status).toBe(403);
    expect((await call('POST', '/donor/listings', listingBody({ listingId: randomUUID() }), vol('vol-fake-van'))).status).toBe(403);
  });

  it('an invalid listing is refused at intake and never becomes a run', async () => {
    const before = d.repo.tickets.size;
    expect((await list({ portions: 0 })).res).toMatchObject({ status: 422, body: { error: 'INVALID_LISTING' } });
    expect((await list({ readyAt: clock.now() + 60_000 })).res).toMatchObject({ status: 422, body: { error: 'INVALID_READY_AT' } });
    expect(d.repo.tickets.size).toBe(before);
  });

  it('a donor sees only their own listings, with three states and nothing about the team', async () => {
    const { listingId } = await list();
    const mine = (await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ listingId, packaging: 'BULK_VESSELS', portions: 30, state: 'Received' });
    expect(Object.keys(mine[0]!).sort()).toEqual(['booked', 'createdAt', 'deliveredAt', 'listingId', 'mealPointHeld', 'message', 'packaging', 'portions', 'readyAt', 'retryReady', 'state']);
    expect(mine[0]!.deliveredAt).toBeNull();
    d.repo.volunteers.set('donor-fake-2', { volunteerId: 'donor-fake-2', displayName: '[FAKE] Other caterer', approved: true, verified: false, kind: 'donor' });
    expect((await call('GET', '/donor/listings', {}, { userId: 'donor-fake-2', groups: ['donor'] })).body).toEqual([]);
  });
});

describe('bulk vessels', () => {
  it('go only to a meal point that can serve bulk, and wake only volunteers with a car or van', async () => {
    const { listingId } = await list();
    const t = (await d.repo.getTicket(listingId))!;
    expect(t.status).toBe('matching');
    expect(t.supplyHold).toMatchObject({ type: 'meal_point', itemId: mealPointId('shelter-fake-01'), quantity: 30 });
    expect(pinged()).toEqual(['vol-fake-van']); // the scooter and the bike are not woken
    // The tray photo was not pixelated away just because nobody is in it.
    expect(t.blurredImageKey).toBeDefined();
    expect(t.rawImageKey).toBeUndefined();
    expect((await d.repo.listEvents(listingId)).map((e) => e.reasonCode)).toEqual(expect.arrayContaining(['FOOD_LISTED', 'FOOD_CHECKED']));
  });

  it('a volunteer without a car or van cannot accept, even by calling the API directly', async () => {
    const { listingId } = await list();
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ error: 'VEHICLE_REQUIRED' });
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-van'))).body).toEqual({ status: 'assigned' });
  });

  it('a pair can take bulk when one of them brings the van', async () => {
    d.repo.volunteers.get('vol-fake-asha')!.buddyId = 'vol-fake-van';
    d.repo.volunteers.get('vol-fake-van')!.buddyId = 'vol-fake-asha';
    const { listingId } = await list();
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'assigned' });
    expect((await d.repo.getTicket(listingId))!.team!.sort()).toEqual(['vol-fake-asha', 'vol-fake-van']);
  });

  it('never to a packs-only hunger spot: with no bulk-capable meal point free, a coordinator decides', async () => {
    d.repo.supply.get(mealPointId('shelter-fake-01'))!.available = 10;
    d.repo.supply.get(mealPointId('shelter-fake-02'))!.available = 10;
    const { listingId } = await list({ portions: 30 });
    expect(await d.repo.getTicket(listingId)).toMatchObject({ status: 'escalated', escalationReason: 'NO_MEAL_POINT', queue: 'P2' });
  });

  it('meal point capacity is held: a second bulk run goes elsewhere once the first fills a kitchen', async () => {
    const a = await list({ portions: 60 });
    const b = await list({ portions: 30 });
    expect((await d.repo.getTicket(a.listingId))!.supplyHold!.itemId).toBe(mealPointId('shelter-fake-01'));
    expect((await d.repo.getTicket(b.listingId))!.supplyHold!.itemId).toBe(mealPointId('shelter-fake-02'));
  });

  it('closes only with the drop-off photo AND the meal point caretaker code', async () => {
    const { listingId } = await list();
    await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-van'));
    const up = (await call('POST', `/volunteer/tickets/${listingId}/dropoff-upload`, {}, vol('vol-fake-van'))).body as { key: string };
    await d.images.put(up.key, JPEG, 'image/jpeg');
    expect((await call('POST', `/volunteer/tickets/${listingId}/close`, { outcome: 'helped', photoKey: up.key }, vol('vol-fake-van'))).body).toEqual({ error: 'CODE_NOT_ISSUED' });
    // Another place's caretaker cannot see or confirm it.
    expect((await call('POST', `/caretaker/tickets/${listingId}/code`, {}, caretaker('shelter-fake-02'))).status).toBe(404);
    const incoming = (await call('GET', '/caretaker/incoming', {}, caretaker('shelter-fake-01'))).body as { food: unknown }[];
    expect(incoming[0]!.food).toEqual({ packaging: 'BULK_VESSELS', portions: 30 });
    const { code } = (await call('POST', `/caretaker/tickets/${listingId}/code`, {}, caretaker('shelter-fake-01'))).body as { code: string };
    expect((await call('POST', `/volunteer/tickets/${listingId}/close`, { outcome: 'helped', photoKey: up.key, code }, vol('vol-fake-van'))).body).toEqual({ status: 'helped' });
    // Proof for the donor: delivered and confirmed by the meal point's code, with the time and nothing about where.
    const [mine] = (await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[];
    expect(mine).toMatchObject({ state: 'Resolved', deliveredAt: clock.now(), message: expect.stringContaining('one-time code') });
    expect(JSON.stringify(mine)).not.toMatch(/shelter-fake|lat|lng|vol-fake/);
  });

  it('at night the two-person rule still holds: a verified partner van may go alone', async () => {
    start(23);
    const { listingId } = await list();
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-van'))).body).toEqual({ status: 'assigned' });
    expect((await d.repo.getTicket(listingId))!.nightRun).toBe(true);
  });
});

describe('individual packs', () => {
  it('any volunteer can take packs, by bike or scooter', async () => {
    const { listingId } = await list({ packaging: 'INDIVIDUAL_PACKS', portions: 20 });
    expect(pinged()).toEqual(expect.arrayContaining(['vol-fake-asha', 'vol-fake-ravi', 'vol-fake-van']));
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-ravi'))).body).toEqual({ status: 'assigned' });
  });

  it('packs may go to a hunger spot that cannot serve bulk', async () => {
    d.repo.supply.get(mealPointId('shelter-fake-01'))!.available = 0;
    d.repo.supply.get(mealPointId('shelter-fake-02'))!.available = 0;
    const { listingId } = await list({ packaging: 'INDIVIDUAL_PACKS', portions: 20 });
    expect((await d.repo.getTicket(listingId))!.supplyHold!.itemId).toBe(mealPointId('hunger-fake-01'));
  });
});

describe('food safety over time', () => {
  it('no dispatch without a tray photo: the run goes to a coordinator', async () => {
    const { listingId } = await list({}, { photo: false });
    expect(await d.repo.getTicket(listingId)).toMatchObject({ status: 'escalated', escalationReason: 'BLUR_FAILED' });
  });

  it('food not picked up within its window is not offered or accepted', async () => {
    const { listingId } = await list({ packaging: 'INDIVIDUAL_PACKS' });
    clock.advance(PICKUP_WINDOW_MS);
    const inbox = (await route(d, { method: 'GET', path: '/volunteer/tickets', query: { near: 'tuhsv' }, body: {}, principal: vol('vol-fake-asha'), headers: {} })).body as { ticketId: string }[];
    expect(inbox.map((t) => t.ticketId)).not.toContain(listingId);
    expect((await call('POST', `/volunteer/tickets/${listingId}/accept`, {}, vol('vol-fake-asha'))).status).toBe(409);
  });

  it('a citizen report at the caterer door is its own ticket, never merged into the food run', async () => {
    const { listingId } = await list();
    const reportId = randomUUID();
    await call('POST', '/reports/upload', { reportId });
    await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
    await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), ...KAROL_BAGH, capturedAt: clock.now() });
    expect(await d.repo.getTicket(reportId)).toBeDefined();
    expect((await d.repo.getTicket(listingId))!.reportCount).toBe(1);
  });
});

describe('ready later (booking)', () => {
  const book = async (hoursAhead: number) => {
    const listingId = randomUUID();
    const res = await call('POST', '/donor/listings', { listingId, ...listingBody({ readyAt: clock.now() + hoursAhead * 3600_000 }) }, DONOR);
    return { listingId, res };
  };

  it('dispatches nothing until the donor marks it ready with the tray photo', async () => {
    const { listingId, res } = await book(2);
    expect(res).toMatchObject({ status: 200, body: { listingId, nightPickup: false } });
    expect(await d.repo.getTicket(listingId)).toMatchObject({ status: 'booked' });
    expect(d.timers.pending.get(`book-${listingId}`)?.payload).toEqual({ kind: 'booking_expiry', ticketId: listingId });
    expect(pinged()).toEqual([]);
    const mine = (await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[];
    expect(mine[0]).toMatchObject({ booked: true, state: 'Received' });

    clock.advance(2 * 3600_000);
    await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
    expect((await call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR)).body).toEqual({ listingId });
    await d.workflow.lastRun;
    const t = (await d.repo.getTicket(listingId))!;
    expect(t.status).toBe('matching');
    expect(t.food!.safeUntil).toBe(clock.now() + PICKUP_WINDOW_MS); // the window starts when it is actually ready
    expect(pinged()).toEqual(['vol-fake-van']);
    expect((await d.repo.listEvents(listingId)).map((e) => e.reasonCode)).toEqual(expect.arrayContaining(['FOOD_BOOKED', 'FOOD_READY']));
    expect(d.timers.pending.has(`book-${listingId}`)).toBe(false);
    // A second tap is a replay, not an error.
    expect((await call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR)).status).toBe(200);
  });

  it('a booking never marked ready closes by itself and its photo is deleted', async () => {
    const { listingId } = await book(1);
    await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
    clock.advance(1 * 3600_000 + PICKUP_WINDOW_MS);
    await d.timers.runDue(clock.now());
    const t = (await d.repo.getTicket(listingId))!;
    expect(t).toMatchObject({ status: 'closed_by_coordinator', closeReason: 'BOOKING_EXPIRED' });
    expect(await d.images.exists(`raw/${listingId}.jpg`)).toBe(false);
    // Only the ~1.2 km cell is kept, not the caterer's exact spot.
    expect([t.lat, t.lng]).not.toEqual([KAROL_BAGH.lat, KAROL_BAGH.lng]);
    expect(t.geohash6).toBe(geohash(KAROL_BAGH.lat, KAROL_BAGH.lng, 6));
    expect(geohash(t.lat, t.lng, 6)).toBe(t.geohash6);
    expect(t.geohash7).toBe(geohash(t.lat, t.lng, 7));
    expect((await call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR)).body).toEqual({ error: 'NOT_BOOKED' });
  });

  it('no booking without its expiry timer, and a replay re-arms it', async () => {
    const set = d.timers.set.bind(d.timers);
    d.timers.set = async () => Promise.reject(new Error('scheduler down'));
    const listingId = randomUUID();
    const body = { listingId, ...listingBody({ readyAt: clock.now() + 3600_000 }) };
    await expect(call('POST', '/donor/listings', body, DONOR)).rejects.toThrow('scheduler down');
    expect(await d.repo.getTicket(listingId)).toBeUndefined(); // nothing was booked
    d.timers.set = set;
    expect((await call('POST', '/donor/listings', body, DONOR)).status).toBe(200);
    d.timers.pending.clear(); // the timer was lost after the booking was written
    expect((await call('POST', '/donor/listings', body, DONOR)).status).toBe(200);
    expect(d.timers.pending.has(`book-${listingId}`)).toBe(true);
    // A timer whose booking was never written does nothing.
    await expect(onTimer(d, { kind: 'booking_expiry', ticketId: randomUUID() })).resolves.toBeUndefined();
  });

  it('a Food ready that moved the booking but failed to start the run can be sent again', async () => {
    const { listingId } = await book(1);
    await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
    const start = d.workflow.start.bind(d.workflow);
    d.workflow.start = async () => Promise.reject(new Error('Step Functions down'));
    await expect(call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR)).rejects.toThrow('Step Functions down');
    d.workflow.start = start;
    const mine = (await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[];
    expect(mine.find((l) => l.listingId === listingId)).toMatchObject({ booked: false, retryReady: true });
    expect((await call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR)).status).toBe(200);
    await d.workflow.lastRun;
    expect((await d.repo.getTicket(listingId))!.status).toBe('matching');
    const after = (await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[];
    expect(after.find((l) => l.listingId === listingId)).toMatchObject({ retryReady: false });
  });

  it('holds meal point space from booking until ready, then matching takes it again; expiry gives it back', async () => {
    const stock = () => [...d.repo.supply.values()].filter((i) => i.type === 'meal_point').reduce((n, i) => n + i.available, 0);
    const before = stock();
    const { listingId, res } = await book(1);
    expect(res.body).toMatchObject({ mealPointHeld: true });
    const t = (await d.repo.getTicket(listingId))!;
    expect(t.supplyHold).toMatchObject({ type: 'meal_point', quantity: 30 });
    expect(stock()).toBe(before - 30);
    expect(((await call('GET', '/donor/listings', {}, DONOR)).body as Record<string, unknown>[])[0]).toMatchObject({ mealPointHeld: true });

    await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
    await call('POST', `/donor/listings/${listingId}/ready`, {}, DONOR);
    await d.workflow.lastRun;
    expect((await d.repo.getTicket(listingId))!).toMatchObject({ status: 'matching', supplyHold: { itemId: t.supplyHold!.itemId } });
    expect(stock()).toBe(before - 30); // released and taken again: held once, not twice

    // A second booking that is never marked ready gives its space back when it expires.
    const late = await book(1);
    expect(stock()).toBe(before - 60);
    clock.advance(3600_000 + PICKUP_WINDOW_MS);
    await d.timers.runDue(clock.now());
    expect(stock()).toBe(before - 30);
    expect(await d.repo.getTicket(late.listingId)).toMatchObject({ status: 'closed_by_coordinator' });
  });

  it('books anyway when no meal point has space, and says so', async () => {
    for (const i of d.repo.supply.values()) if (i.type === 'meal_point') i.available = 0;
    const { listingId, res } = await book(1);
    expect(res).toMatchObject({ status: 200, body: { mealPointHeld: false } });
    expect((await d.repo.getTicket(listingId))!.supplyHold).toBeUndefined();
    expect(((await call('GET', '/donor/listings', {}, DONOR)).body as { message: string }[])[0]!.message).toContain('No meal point has space right now');
  });

  it('only the donor who booked can mark it ready', async () => {
    const { listingId } = await book(1);
    d.repo.volunteers.set('donor-fake-2', { volunteerId: 'donor-fake-2', displayName: '[FAKE] Other caterer', approved: true, verified: false, kind: 'donor' });
    expect((await call('POST', `/donor/listings/${listingId}/ready`, {}, { userId: 'donor-fake-2', groups: ['donor'] })).status).toBe(404);
  });

  it('warns the donor when the pickup falls in the night window', async () => {
    expect((await book(9)).res.body).toMatchObject({ nightPickup: true }); // 14:00 + 9 h = 23:00 IST
  });
});

describe('coordinator sets the vehicle', () => {
  it('records a checked vehicle and rejects unknown ones', async () => {
    expect((await call('POST', '/coordinator/volunteers/vol-fake-ravi/approve', { verified: true, vehicleType: 'CAR' }, COORD)).body).toMatchObject({ vehicleType: 'CAR' });
    expect(d.repo.volunteers.get('vol-fake-ravi')!.vehicleType).toBe('CAR');
    expect((await call('POST', '/coordinator/volunteers/vol-fake-ravi/approve', { vehicleType: 'TRUCK' }, COORD)).status).toBe(400);
    // Re-approving without a vehicle keeps the one on record.
    expect((await call('POST', '/coordinator/volunteers/vol-fake-ravi/approve', { verified: true }, COORD)).body).toMatchObject({ vehicleType: 'CAR' });
  });
});
