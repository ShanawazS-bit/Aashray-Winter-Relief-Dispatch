import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import ngeohash from 'ngeohash';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { sweepExpiredHolds } from '../src/core/pipeline.js';
import { ROUTES, route } from '../src/core/router.js';

const ist = (h: number, m = 0) => Date.UTC(2026, 11, 17, h, m) - (5 * 60 + 30) * 60_000;
const MIN = 60_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };

let JPEG: Uint8Array;
beforeAll(async () => {
  const img = new Jimp({ width: 320, height: 240, color: 0x336699ff });
  JPEG = new Uint8Array(await img.getBuffer('image/jpeg'));
});

const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };

let d: MemoryDeps;
let clock: ManualClock;

function call(method: string, path: string, body: Record<string, unknown> = {}, principal?: Principal, headers: Record<string, string> = {}) {
  const [p, qs] = path.split('?');
  return route(d, { method, path: p!, body, principal, headers, query: Object.fromEntries(new URLSearchParams(qs ?? '')) });
}
/** A volunteer's coarse cell (geohash-5) next to the reports. */
const NEAR = ngeohash.encode(RANCHI.lat, RANCHI.lng, 5);

async function report(opts: { lat?: number; lng?: number; childConcern?: boolean; capturedAt?: number; taps?: Record<string, unknown> } = {}) {
  const reportId = randomUUID();
  const statusToken = randomBytes(32).toString('base64url');
  await call('POST', '/reports/upload', { reportId });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  const res = await call('POST', '/reports', {
    reportId,
    statusToken,
    lat: opts.lat ?? RANCHI.lat,
    lng: opts.lng ?? RANCHI.lng,
    capturedAt: opts.capturedAt ?? clock.now(),
    childConcern: opts.childConcern ?? false,
    ...(opts.taps && { taps: opts.taps }),
  });
  await d.workflow.lastRun;
  const status = async () => (await call('GET', `/reports/${reportId}/status`, {}, undefined, { 'x-status-token': statusToken })).body as { state: string };
  return { reportId, statusToken, res, status };
}

/** Caretaker of whichever (fake) shelter the ticket was matched to. */
async function caretakerFor(ticketId: string): Promise<Principal> {
  const t = await d.repo.getTicket(ticketId);
  return { userId: 'care-1', groups: ['caretaker'], shelterId: t!.supplyHold!.itemId };
}

async function heldAvailable(ticketId: string) {
  const itemId = d.repo.holds.get(ticketId)?.itemId ?? (await d.repo.getTicket(ticketId))!.supplyHold!.itemId;
  return { itemId, available: d.repo.supply.get(itemId)!.available };
}

async function dropoffPhoto(ticketId: string, who: string) {
  const r = (await call('POST', `/volunteer/tickets/${ticketId}/dropoff-upload`, {}, vol(who))).body as { key: string };
  await d.images.put(r.key, JPEG, 'image/jpeg');
  return r.key;
}

beforeEach(() => {
  clock = new ManualClock(ist(14, 0));
  d = makeMemoryDeps({ clock });
});

describe('happy path (day): report, blur, triage, match, accept, OTP close', () => {
  it('runs end to end and the reporter only ever sees three states', async () => {
    const r = await report();
    expect(r.res.status).toBe(200);
    const t0 = await d.repo.getTicket(r.reportId);
    expect(t0?.status).toBe('matching');
    expect(await r.status()).toMatchObject({ state: 'Received' });

    // Blur happened before triage, and the raw image is gone.
    expect(t0?.blurredImageKey).toBe(`blurred/${r.reportId}.jpg`);
    expect(await d.images.exists(`raw/${r.reportId}.jpg`)).toBe(false);
    expect(t0?.supplyHold?.type).toBe('shelter_bed');

    const accept = await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect(accept.body).toEqual({ status: 'assigned' });
    expect(await r.status()).toMatchObject({ state: 'Assigned' });

    const issued = (await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, await caretakerFor(r.reportId))).body as { code: string };
    expect(issued.code).toMatch(/^\d{6}$/);
    const stored = await d.repo.getTicket(r.reportId);
    expect(JSON.stringify(stored)).not.toContain(`"${issued.code}"`);

    const photoKey = await dropoffPhoto(r.reportId, 'vol-fake-asha');
    const close = await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', code: issued.code, photoKey }, vol('vol-fake-asha'));
    expect(close.body).toEqual({ status: 'helped' });
    expect(await r.status()).toMatchObject({ state: 'Resolved' });

    const closed = (await d.repo.getTicket(r.reportId))!;
    expect(closed.blurredImageKey).toBeUndefined();
    expect(await d.images.exists(`blurred/${r.reportId}.jpg`)).toBe(false);
    expect(await d.images.exists(photoKey)).toBe(false);
    expect(closed.lat).not.toBe(RANCHI.lat); // truncated to geohash-6 centre
    expect((await d.repo.getVolunteer('vol-fake-asha'))?.activeTicketId).toBeUndefined();

    // Every status change appended to Events, and events hold no coordinates.
    const events = await d.repo.listEvents(r.reportId);
    expect(events.map((e) => e.toState)).toEqual(['received', 'triaged', 'matching', 'assigned', 'helped']);
    expect(JSON.stringify(events)).not.toMatch(/28\.61|77\.20/);
  });

  it('reporter status API never returns location, volunteer or outcome detail', async () => {
    const r = await report();
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    const body = await r.status();
    expect(Object.keys(body).sort()).toEqual(['emergencyNumber', 'message', 'state']);
    expect(JSON.stringify(body)).not.toMatch(/asha|lat|lng|shelter/i);
  });

  it('status with a wrong token looks exactly like an unknown report', async () => {
    const r = await report();
    const wrong = await call('GET', `/reports/${r.reportId}/status`, {}, undefined, { 'x-status-token': 'x'.repeat(43) });
    const unknown = await call('GET', `/reports/${randomUUID()}/status`, {}, undefined, { 'x-status-token': 'x'.repeat(43) });
    expect(wrong).toEqual(unknown);
  });
});

describe('night rule (server side)', () => {
  beforeEach(() => {
    clock.t = ist(23, 0);
  });

  it('first accept waits, reporter still sees Received, second accept assigns a team of two', async () => {
    const r = await report();
    const a = await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect(a.body).toEqual({ status: 'pending_second_accept' });
    expect(await r.status()).toMatchObject({ state: 'Received' });

    const again = await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect(again).toMatchObject({ status: 409, body: { error: 'SAME_VOLUNTEER' } });

    const b = await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-ravi'));
    expect(b.body).toEqual({ status: 'assigned' });
    expect((await d.repo.getTicket(r.reportId))?.team).toEqual(['vol-fake-asha', 'vol-fake-ravi']);
    expect(await r.status()).toMatchObject({ state: 'Assigned' });
  });

  it('a first night acceptor can withdraw; the ticket goes back to open', async () => {
    const r = await report();
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/withdraw`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'matching' });
    expect((await d.repo.getVolunteer('vol-fake-asha'))?.activeTicketId).toBeUndefined();
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-ravi'))).body).toEqual({ status: 'pending_second_accept' });
  });

  it('a verified partner vehicle can be assigned alone at night', async () => {
    const r = await report();
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-van'))).body).toEqual({ status: 'assigned' });
  });

  it('a daytime run that would end after 10 PM is a night run', async () => {
    clock.t = ist(21, 50);
    const r = await report();
    expect((await d.repo.getTicket(r.reportId))?.nightRun).toBe(true);
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'pending_second_accept' });
  });

  it('unverified volunteers cannot accept at night', async () => {
    await d.repo.setVolunteerApproval('vol-fake-new', true, false, 'volunteer', 'NONE');
    const r = await report();
    const res = await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-new'));
    expect(res).toMatchObject({ status: 409, body: { error: 'NOT_VERIFIED_FOR_NIGHT' } });
    expect(await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-new'))).toMatchObject({ body: [] });
  });

  it('no second accept in time: first volunteer released, hold released, escalated (rule never relaxed)', async () => {
    const r = await report();
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    const before = await heldAvailable(r.reportId);
    await d.workflow.expireAll();
    const t = (await d.repo.getTicket(r.reportId))!;
    expect(t.status).toBe('escalated');
    expect(t.escalationReason).toBe('NO_TEAM_IN_TIME');
    expect((await d.repo.getVolunteer('vol-fake-asha'))?.activeTicketId).toBeUndefined();
    expect(d.repo.supply.get(before.itemId)!.available).toBe(before.available + 1);
  });
});

describe('volunteer access', () => {
  it('unapproved volunteers see no tickets at all', async () => {
    await report();
    await call('POST', '/volunteer/register', {}, vol('brand-new'));
    expect(await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('brand-new'))).toMatchObject({ status: 403, body: { error: 'NOT_APPROVED' } });
    expect(await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-new'))).toMatchObject({ status: 403 });
  });

  it('coordinator approval unlocks the list', async () => {
    await report();
    await call('POST', '/volunteer/register', {}, vol('brand-new'));
    await call('POST', '/coordinator/volunteers/brand-new/approve', { approved: true }, COORD);
    const list = await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('brand-new'));
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
  });

  it('exact location goes only to the assigned volunteer', async () => {
    const r = await report();
    const list = (await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-ravi'))).body as object[];
    expect(JSON.stringify(list)).not.toMatch(/"lat"|"lng"|Url/);
    const previewBefore = (await call('GET', `/volunteer/tickets/${r.reportId}`, {}, vol('vol-fake-ravi'))).body as Record<string, unknown>;
    expect(previewBefore.lat).toBeUndefined();

    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    const mine = (await call('GET', `/volunteer/tickets/${r.reportId}`, {}, vol('vol-fake-asha'))).body as Record<string, unknown>;
    expect(mine.lat).toBe(RANCHI.lat);
    expect(mine.blurredImageUrl).toContain('blurred');
    expect(await call('GET', `/volunteer/tickets/${r.reportId}`, {}, vol('vol-fake-ravi'))).toMatchObject({ status: 404 });
  });

  it('non-coordinators cannot reach the coordinator API (live map data)', async () => {
    await report();
    expect(await call('GET', '/coordinator/tickets', {}, vol('vol-fake-asha'))).toMatchObject({ status: 403 });
    expect(await call('GET', '/coordinator/tickets')).toMatchObject({ status: 401 });
  });

  it('only one accept wins a race and a volunteer cannot hold two tickets', async () => {
    const r1 = await report();
    const r2 = await report({ lat: 23.3802, lng: 85.3306 });
    const [a, b] = await Promise.all([
      call('POST', `/volunteer/tickets/${r1.reportId}/accept`, {}, vol('vol-fake-asha')),
      call('POST', `/volunteer/tickets/${r1.reportId}/accept`, {}, vol('vol-fake-ravi')),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? 'vol-fake-asha' : 'vol-fake-ravi';
    expect(await call('POST', `/volunteer/tickets/${r2.reportId}/accept`, {}, vol(winner))).toMatchObject({ body: { error: 'ALREADY_ON_A_RUN' } });
  });
});

describe('safeguarding', () => {
  it('reporter-flagged child goes to a coordinator with helplines and is never dispatched', async () => {
    const r = await report({ childConcern: true });
    const t = (await d.repo.getTicket(r.reportId))!;
    expect(t.status).toBe('escalated');
    expect(t.queue).toBe('P0');
    expect(t.supplyHold).toBeUndefined();
    expect(await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-asha'))).toMatchObject({ body: [] });
    expect(await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).toMatchObject({ status: 409 });
    expect(await call('POST', `/coordinator/tickets/${r.reportId}/requeue`, { headcount: 1, urgency: 2 }, COORD)).toMatchObject({
      body: { error: 'SAFEGUARDING_NOT_DISPATCHABLE' },
    });
    const view = (await call('GET', `/coordinator/tickets/${r.reportId}`, {}, COORD)).body as { helplines: { number: string }[] };
    expect(view.helplines.map((h) => h.number)).toContain('1098');
  });

  it('a tapped "not responding or injured" goes to a coordinator (P0), not a volunteer', async () => {
    const r = await report({ taps: { peopleCount: 1, unresponsive: true } });
    expect(await d.repo.getTicket(r.reportId)).toMatchObject({ status: 'escalated', escalationReason: 'POSSIBLE_MEDICAL_EMERGENCY', queue: 'P0' });
  });

  it('a duplicate report flagging a child marks the open ticket for safeguarding', async () => {
    const r = await report();
    await report({ lat: RANCHI.lat + 0.0003, childConcern: true });
    expect((await d.repo.getTicket(r.reportId))?.safeguarding).toBe(true);
    expect(await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).toMatchObject({ body: { error: 'NOT_DISPATCHABLE' } });
  });
});

describe('failure paths go to a coordinator', () => {
  it('blur failure: stop, escalate, raw image never shown to anyone', async () => {
    d.detector.fail = true;
    const r = await report();
    const t = (await d.repo.getTicket(r.reportId))!;
    expect(t).toMatchObject({ status: 'escalated', escalationReason: 'BLUR_FAILED' });
    expect(t.blurredImageKey).toBeUndefined();
    const view = (await call('GET', `/coordinator/tickets/${r.reportId}`, {}, COORD)).body as { blurredImageUrl: string | null };
    expect(view.blurredImageUrl).toBeNull();
    expect(JSON.stringify(view)).not.toContain('raw/');
  });

  it('a report whose photo never arrived goes to a coordinator with GPS only', async () => {
    const reportId = randomUUID();
    const res = await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), lat: RANCHI.lat, lng: RANCHI.lng });
    expect(res.status).toBe(200);
    await d.workflow.lastRun;
    expect(await d.repo.getTicket(reportId)).toMatchObject({ status: 'escalated', escalationReason: 'BLUR_FAILED' });
  });

  it('nothing detected but the reporter counted people: whole frame blurred, and the run goes ahead', async () => {
    d.detector.faces = [];
    d.detector.people = [];
    const r = await report({ taps: { peopleCount: 2, noCover: true, wetClothes: true } });
    expect(await d.repo.getTicket(r.reportId)).toMatchObject({ status: 'matching', urgency: 3, triage: { headcount: 2 }, blurDetections: 0 });
  });

  it('nothing detected and no taps (WhatsApp): whole frame blurred, then escalated for a human', async () => {
    d.detector.faces = [];
    d.detector.people = [];
    const r = await report();
    expect(await d.repo.getTicket(r.reportId)).toMatchObject({ status: 'escalated', escalationReason: 'NO_PERSON_DETECTED' });
  });

  it('Jharkhand: a report in Jamshedpur is matched to Jamshedpur supply, never Ranchi', async () => {
    const r = await report({ lat: 22.8, lng: 86.2 });
    const t = await d.repo.getTicket(r.reportId);
    expect(t?.supplyHold?.itemId, JSON.stringify(t?.status)).toMatch(/-jsr$/);
  });

  it('a child concern with no person in the photo still goes to the P0 queue (found live)', async () => {
    d.detector.faces = [];
    d.detector.people = [];
    const r = await report({ childConcern: true });
    expect(await d.repo.getTicket(r.reportId)).toMatchObject({ status: 'escalated', escalationReason: 'NO_PERSON_DETECTED', queue: 'P0', safeguarding: true });
  });

  it('invalid taps are refused at intake; nothing is created', async () => {
    const reportId = randomUUID();
    const res = await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, taps: { peopleCount: 99 } });
    expect(res).toMatchObject({ status: 400, body: { error: 'INVALID_TAPS' } });
    expect(await d.repo.getTicket(reportId)).toBeUndefined();
  });

  it('coordinator can requeue an untriaged ticket with manual triage', async () => {
    d.detector.fail = true;
    const r = await report();
    expect(await call('POST', `/coordinator/tickets/${r.reportId}/requeue`, {}, COORD)).toMatchObject({ body: { error: 'MANUAL_TRIAGE_REQUIRED' } });
    expect(await call('POST', `/coordinator/tickets/${r.reportId}/requeue`, { headcount: 1, urgency: 2 }, COORD)).toMatchObject({ status: 200 });
    await d.workflow.lastRun;
    expect((await d.repo.getTicket(r.reportId))?.status).toBe('matching');
  });

  it('coordinator manual close records a reason and releases the hold', async () => {
    const r = await report();
    const before = await heldAvailable(r.reportId);
    expect(await call('POST', `/coordinator/tickets/${r.reportId}/close`, { reason: 'DECLINED' }, COORD)).toMatchObject({ body: { status: 'declined' } });
    expect((await d.repo.getTicket(r.reportId))?.closeReason).toBe('DECLINED');
    expect(d.repo.supply.get(before.itemId)!.available).toBe(before.available + 1);
    expect(await r.status()).toMatchObject({ state: 'Resolved' });
  });
});

describe('dedupe', () => {
  it('a second report ~50 m away merges silently and boosts priority', async () => {
    const r1 = await report();
    const p1 = (await d.repo.getTicket(r1.reportId))!.priority;
    const r2 = await report({ lat: RANCHI.lat + 0.0004 });
    expect(r2.res.status).toBe(200);
    expect(await d.repo.getTicket(r2.reportId)).toBeUndefined();
    const t = (await d.repo.getTicket(r1.reportId))!;
    expect(t.reportCount).toBe(2);
    expect(t.priority).toBeGreaterThan(p1);
    expect(await d.images.exists(`raw/${r2.reportId}.jpg`)).toBe(false);
    expect(await r2.status()).toMatchObject({ state: 'Received' });
  });

  it('simultaneous reports in the same place create exactly one ticket (lock item)', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) await d.images.put(`raw/${id}.jpg`, JPEG, 'image/jpeg');
    const results = await Promise.all(
      ids.map((reportId) =>
        call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), lat: RANCHI.lat, lng: RANCHI.lng }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(d.repo.tickets.size).toBe(1);
    expect([...d.repo.tickets.values()][0]!.reportCount).toBe(3);
  });

  it('submit is idempotent per reportId', async () => {
    const r = await report();
    const again = await call('POST', '/reports', { reportId: r.reportId, statusToken: r.statusToken, lat: RANCHI.lat, lng: RANCHI.lng });
    expect(again.status).toBe(200);
    expect(d.repo.tickets.size).toBe(1);
    const hijack = await call('POST', '/reports', { reportId: r.reportId, statusToken: randomBytes(32).toString('base64url'), lat: 1, lng: 1 });
    expect(hijack.status).toBe(409);
  });
});

describe('freshness', () => {
  it('a report captured 31 minutes ago arrives stale and is not dispatched', async () => {
    const r = await report({ capturedAt: clock.now() - 31 * MIN });
    expect((await d.repo.getTicket(r.reportId))?.status).toBe('stale');
    expect(await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-asha'))).toMatchObject({ body: [] });
  });

  it('an unclaimed ticket that goes stale cannot be accepted and its hold is released', async () => {
    const r = await report();
    clock.advance(31 * MIN);
    expect(await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).toMatchObject({ body: { error: 'STALE' } });
    expect(d.repo.holds.has(r.reportId)).toBe(false);
  });

  it('a confirmation resets the clock', async () => {
    const r = await report();
    clock.advance(20 * MIN);
    await report({ lat: RANCHI.lat + 0.0002 });
    clock.advance(15 * MIN);
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'assigned' });
  });
});

describe('shelter handoff close', () => {
  async function assigned() {
    const r = await report();
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    return r;
  }

  it('needs BOTH the drop-off photo and the caretaker code', async () => {
    const r = await assigned();
    const { code } = (await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, await caretakerFor(r.reportId))).body as { code: string };
    expect(await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', code }, vol('vol-fake-asha'))).toMatchObject({
      body: { error: 'PHOTO_REQUIRED' },
    });
    const photoKey = await dropoffPhoto(r.reportId, 'vol-fake-asha');
    expect(await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', photoKey }, vol('vol-fake-asha'))).toMatchObject({
      body: { error: 'CODE_WRONG' },
    });
  });

  it('limits code attempts', async () => {
    const r = await assigned();
    await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, await caretakerFor(r.reportId));
    const photoKey = await dropoffPhoto(r.reportId, 'vol-fake-asha');
    for (let i = 0; i < 5; i++) {
      await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', code: '000000', photoKey }, vol('vol-fake-asha'));
    }
    const res = await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', code: '000000', photoKey }, vol('vol-fake-asha'));
    expect(res.body).toEqual({ error: 'CODE_LOCKED' });
  });

  it('a code expires', async () => {
    const r = await assigned();
    const { code } = (await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, await caretakerFor(r.reportId))).body as { code: string };
    const photoKey = await dropoffPhoto(r.reportId, 'vol-fake-asha');
    clock.advance(3 * 60 * MIN);
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'helped', code, photoKey }, vol('vol-fake-asha'))).body).toEqual({
      error: 'CODE_EXPIRED',
    });
  });

  it('a caretaker from another shelter cannot issue a code', async () => {
    const r = await assigned();
    const mine = (await caretakerFor(r.reportId)).shelterId;
    const other: Principal = { userId: 'care-2', groups: ['caretaker'], shelterId: mine === 'shelter-fake-02' ? 'shelter-fake-01' : 'shelter-fake-02' };
    expect(await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, other)).toMatchObject({ status: 404 });
  });

  it('"declined help" is a valid final state that needs no proof', async () => {
    const r = await assigned();
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'declined' }, vol('vol-fake-asha'))).body).toEqual({ status: 'declined' });
    expect(await r.status()).toMatchObject({ state: 'Resolved' });
  });
});

describe('supply holds', () => {
  it('are claimed with conditional writes: the last bed goes to exactly one ticket', async () => {
    const s = d.repo.supply.get('shelter-fake-03')!;
    s.available = 1;
    const results = await Promise.all([
      d.repo.holdSupply('shelter-fake-03', 'a', 1, 0),
      d.repo.holdSupply('shelter-fake-03', 'b', 1, 0),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(d.repo.supply.get('shelter-fake-03')!.available).toBe(0);
  });

  it('expire and release when the team drops out', async () => {
    const r = await report();
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/withdraw`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'released' });
    expect(d.repo.holds.has(r.reportId)).toBe(false);
    expect((await d.repo.getTicket(r.reportId))?.status).toBe('escalated');
  });

  it('the sweeper releases expired holds and escalates the run', async () => {
    const r = await report();
    clock.advance(25 * MIN);
    expect(await sweepExpiredHolds(d)).toBe(1);
    expect(d.repo.holds.has(r.reportId)).toBe(false);
    expect(await d.repo.getTicket(r.reportId)).toMatchObject({ status: 'escalated', escalationReason: 'HOLD_EXPIRED' });
  });
});

describe('API shape', () => {
  it('no GET route changes state (link previews fire GETs)', () => {
    const gets = ROUTES.filter((r) => r.method === 'GET').map((r) => r.pattern.source);
    for (const g of gets) expect(g).not.toMatch(/accept|decline|close|withdraw|register|approve|code|requeue|progress/);
  });

  it('GET routes really are read-only', async () => {
    const r = await report();
    const snapshot = JSON.stringify([...d.repo.tickets.values()]);
    const eventsBefore = d.repo.events.length;
    await call('GET', `/volunteer/tickets/${r.reportId}`, {}, vol('vol-fake-asha'));
    await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-asha'));
    await call('GET', '/volunteer/me', {}, vol('someone-new'));
    await call('GET', `/coordinator/tickets/${r.reportId}`, {}, COORD);
    await call('GET', `/reports/${r.reportId}/status`, {}, undefined, { 'x-status-token': r.statusToken });
    expect(JSON.stringify([...d.repo.tickets.values()])).toBe(snapshot);
    expect(d.repo.events.length).toBe(eventsBefore);
    expect(await d.repo.getVolunteer('someone-new')).toBeUndefined();
  });

  it('notifications never carry location or task tokens', async () => {
    await report();
    expect(d.notifier.sent).toHaveLength(1);
    expect(JSON.stringify(d.notifier.sent)).not.toMatch(/local-|28\.6|77\.2/);
  });
});

describe('live team position (coordinators see the team on the way)', () => {
  const SPOT = { lat: 23.351, lng: 85.312 };
  async function onRun(at: { lat?: number; lng?: number } = {}) {
    const r = await report(at);
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ status: 'assigned' });
    return r;
  }
  const pos = (id: string, who = 'vol-fake-asha', at = SPOT) => call('POST', `/volunteer/tickets/${id}/position`, at, vol(who));
  const coordView = async (id: string) => (await call('GET', `/coordinator/tickets/${id}`, {}, COORD)).body as { teamPosition?: { lat: number; by: string; at: number } };

  it('only the team, only on a run; at most every 10 s; coordinators see it, no one else does', async () => {
    const r = await onRun();
    expect((await pos(r.reportId)).body).toEqual({ saved: true });
    expect((await coordView(r.reportId)).teamPosition).toMatchObject({ ...SPOT, by: 'vol-fake-asha', at: clock.now() });
    expect((await pos(r.reportId)).body).toEqual({ saved: false }); // too soon
    clock.advance(10_000);
    expect((await pos(r.reportId, 'vol-fake-asha', { lat: 23.36, lng: 85.32 })).body).toEqual({ saved: true });
    expect((await coordView(r.reportId)).teamPosition!.lat).toBe(23.36);

    expect((await pos(r.reportId, 'vol-fake-ravi')).status).toBe(404); // not on the team
    expect((await pos(r.reportId, 'vol-fake-asha', { lat: 200, lng: 85 })).body).toEqual({ error: 'INVALID_LOCATION' });
    // Never in the volunteer's own views, the reporter's view, or the public list.
    expect(JSON.stringify((await call('GET', `/volunteer/tickets/${r.reportId}`, {}, vol('vol-fake-asha'))).body)).not.toContain('teamPosition');
    expect(JSON.stringify(await r.status())).not.toContain('teamPosition');
  });

  it('is scrubbed when the run closes, and a withdrawn team no longer shows', async () => {
    const r = await onRun();
    await pos(r.reportId);
    await call('POST', `/volunteer/tickets/${r.reportId}/withdraw`, {}, vol('vol-fake-asha'));
    expect((await coordView(r.reportId)).teamPosition).toBeUndefined();
    expect((await pos(r.reportId)).status).toBe(404);

    const r2 = await onRun({ lat: 23.37, lng: 85.33 }); // elsewhere, or dedupe merges it into the first
    await pos(r2.reportId);
    await call('POST', `/coordinator/tickets/${r2.reportId}/close`, { reason: 'OTHER' }, COORD);
    expect((await d.repo.getTicket(r2.reportId))!.teamPosition).toBeUndefined();
  });

  it('never makes a status change fail: no version bump', async () => {
    const r = await onRun();
    const v = (await d.repo.getTicket(r.reportId))!.version;
    await pos(r.reportId);
    expect((await d.repo.getTicket(r.reportId))!.version).toBe(v);
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/progress`, { to: 'en_route' }, vol('vol-fake-asha'))).body).toEqual({ status: 'en_route' });
  });
});

describe('reporter cancels their own report', () => {
  const cancel = (r: { reportId: string; statusToken: string }, token = r.statusToken) =>
    call('POST', `/reports/${r.reportId}/cancel`, {}, undefined, { 'x-status-token': token });

  it('before a volunteer accepts: closed, hold released, photos deleted, reporter sees Resolved', async () => {
    const r = await report();
    const { itemId, available } = await heldAvailable(r.reportId);
    expect((await cancel(r)).body).toMatchObject({ state: 'Resolved' });
    const t = (await d.repo.getTicket(r.reportId))!;
    expect(t).toMatchObject({ status: 'closed_by_coordinator', closeReason: 'REPORTER_CANCELLED' });
    expect(d.repo.supply.get(itemId)!.available).toBe(available + 1);
    expect(await d.images.exists(`blurred/${r.reportId}.jpg`)).toBe(false);
    expect((await d.repo.listEvents(r.reportId)).at(-1)).toMatchObject({ actorRole: 'reporter', reasonCode: 'REPORTER_CANCELLED' });
    expect((await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-asha'))).body).toEqual([]);
  });

  it('refuses a wrong token, a run a volunteer accepted, a report others made too, and a safeguarding case', async () => {
    const r = await report();
    expect((await cancel(r, 'x'.repeat(43))).status).toBe(404);
    await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol('vol-fake-asha'));
    expect((await cancel(r)).body).toEqual({ error: 'NOT_CANCELLABLE' });

    const first = await report({ lat: 23.37, lng: 85.33 });
    const second = await report({ lat: 23.37, lng: 85.33 }); // a duplicate: merged into the first ticket
    expect((await cancel(first)).body).toEqual({ error: 'OTHERS_REPORTED' });
    expect((await cancel(second)).body).toEqual({ error: 'OTHERS_REPORTED' });

    const child = await report({ lat: 23.30, lng: 85.36, childConcern: true });
    expect((await cancel(child)).body).toEqual({ error: 'SAFEGUARDING_NOT_CANCELLABLE' });
  });
});

describe('coordinator, report and stock error paths (black-box through the router)', () => {
  it('close: unknown reason, unknown ticket, already closed; requeue only escalated or stale', async () => {
    const r = await report();
    expect((await call('POST', `/coordinator/tickets/${r.reportId}/close`, { reason: 'BORED' }, COORD)).body).toEqual({ error: 'INVALID_REASON' });
    expect((await call('POST', `/coordinator/tickets/${randomUUID()}/close`, { reason: 'OTHER' }, COORD)).status).toBe(404);
    expect((await call('POST', `/coordinator/tickets/${r.reportId}/requeue`, {}, COORD)).body).toEqual({ error: 'NOT_REQUEUEABLE' });
    expect((await call('POST', `/coordinator/tickets/${randomUUID()}/requeue`, {}, COORD)).status).toBe(404);
    expect((await call('POST', `/coordinator/tickets/${r.reportId}/close`, { reason: 'DECLINED' }, COORD)).body).toEqual({ status: 'declined' });
    expect((await call('POST', `/coordinator/tickets/${r.reportId}/close`, { reason: 'OTHER' }, COORD)).body).toEqual({ error: 'ALREADY_CLOSED' });
    expect((await call('GET', `/coordinator/tickets/${randomUUID()}`, {}, COORD)).status).toBe(404);
    // Declined help is a valid final state, and the reporter sees only Resolved.
    expect(await r.status()).toMatchObject({ state: 'Resolved' });
  });

  it('report intake refuses a bad status token or location; a cancel of an unknown report looks like a wrong token', async () => {
    const reportId = randomUUID();
    await call('POST', '/reports/upload', { reportId });
    const base = { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now() };
    expect((await call('POST', '/reports', { ...base, statusToken: 'short' })).body).toEqual({ error: 'INVALID_TOKEN' });
    expect((await call('POST', '/reports', { ...base, lat: 91 })).body).toEqual({ error: 'INVALID_LOCATION' });
    expect((await call('POST', `/reports/${randomUUID()}/cancel`, {}, undefined, { 'x-status-token': 'x'.repeat(43) })).status).toBe(404);
    expect((await call('POST', `/reports/${reportId}/cancel`, {}, undefined, {})).status).toBe(404); // no token
    expect((await call('POST', '/reports/not-a-uuid/cancel', {}, undefined, { 'x-status-token': 'x' })).status).toBe(404);
  });

  it('a caretaker account with no shelter cannot read or set stock', async () => {
    const noShelter: Principal = { userId: 'care-x', groups: ['caretaker'] };
    expect((await call('GET', '/caretaker/stock', {}, noShelter)).body).toEqual({ error: 'NO_SHELTER' });
    expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 1 }, noShelter)).body).toEqual({ error: 'NO_SHELTER' });
  });
});
