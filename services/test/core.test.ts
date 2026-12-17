import ngeohash from 'ngeohash';
import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { awaitAcceptStep, escalateStep, sweepExpiredHolds } from '../src/core/pipeline.js';
import { route } from '../src/core/router.js';
import { geohash } from '../src/lib/geo.js';
import { decideAccept } from '../src/lib/nightRule.js';
import { decideRoute, type CleanTriage } from '../src/lib/triage.js';

const ist = (h: number, m = 0) => Date.UTC(2026, 11, 17, h, m) - (5 * 60 + 30) * 60_000;
const MIN = 60_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };

let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
});
beforeEach(() => {
  clock = new ManualClock(ist(14));
  d = makeMemoryDeps({ clock });
});

const call = (method: string, path: string, body: Record<string, unknown> = {}, principal?: Principal) => {
  const [p, qs] = path.split('?');
  return route(d, { method, path: p!, body, principal, headers: {}, query: Object.fromEntries(new URLSearchParams(qs ?? '')) });
};
const RANCHI_BBOX = '23.130,84.940,23.610,85.450';

async function report(opts: { capturedAt?: number; reportId?: string; statusToken?: string } = {}) {
  const reportId = opts.reportId ?? randomUUID();
  const statusToken = opts.statusToken ?? randomBytes(32).toString('base64url');
  await call('POST', '/reports/upload', { reportId });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  const res = await call('POST', '/reports', { reportId, statusToken, ...RANCHI, capturedAt: opts.capturedAt ?? clock.now(), childConcern: false });
  await d.workflow.lastRun;
  return { reportId, statusToken, res };
}

async function assigned(who = 'vol-fake-asha') {
  const r = await report();
  await call('POST', `/volunteer/tickets/${r.reportId}/accept`, {}, vol(who));
  const t = await d.repo.getTicket(r.reportId);
  return { ...r, caretaker: { userId: 'care-1', groups: ['caretaker'], shelterId: t!.supplyHold!.itemId } as Principal };
}

describe('volunteer progress updates', () => {
  it('moves assigned → en_route → awaiting_handoff, in order only', async () => {
    const r = await assigned();
    const path = `/volunteer/tickets/${r.reportId}/progress`;
    expect((await call('POST', path, { to: 'en_route' }, vol('vol-fake-asha'))).body).toEqual({ status: 'en_route' });
    expect((await call('POST', path, { to: 'en_route' }, vol('vol-fake-asha'))).status).toBe(409);
    expect((await call('POST', path, { to: 'awaiting_handoff' }, vol('vol-fake-asha'))).body).toEqual({ status: 'awaiting_handoff' });
    const events = await d.repo.listEvents(r.reportId);
    expect(events.map((e) => e.reasonCode)).toEqual(expect.arrayContaining(['EN_ROUTE', 'AWAITING_HANDOFF']));
  });

  it('rejects unknown target states and volunteers who are not on the team', async () => {
    const r = await assigned();
    const path = `/volunteer/tickets/${r.reportId}/progress`;
    expect((await call('POST', path, { to: 'helped' }, vol('vol-fake-asha'))).body).toEqual({ error: 'INVALID_STATE' });
    expect((await call('POST', path, { to: 'en_route' }, vol('vol-fake-ravi'))).status).toBe(404);
  });

  it('a volunteer not on the team cannot withdraw from it', async () => {
    const r = await assigned();
    expect((await call('POST', `/volunteer/tickets/${r.reportId}/withdraw`, {}, vol('vol-fake-ravi'))).body).toEqual({ error: 'NOT_ON_TEAM' });
  });
});

describe('caretaker view', () => {
  it('lists only runs to their own shelter, with no location or identity', async () => {
    const r = await assigned();
    const list = (await call('GET', '/caretaker/incoming', {}, r.caretaker)).body as Record<string, unknown>[];
    expect(list).toEqual([{ ticketId: r.reportId, ref: r.reportId.slice(0, 8), status: 'assigned', people: 1, food: null, codeIssued: false }]);
    await call('POST', `/caretaker/tickets/${r.reportId}/code`, {}, r.caretaker);
    expect(((await call('GET', '/caretaker/incoming', {}, r.caretaker)).body as { codeIssued: boolean }[])[0]!.codeIssued).toBe(true);
    const other: Principal = { userId: 'care-2', groups: ['caretaker'], shelterId: 'shelter-fake-01' === r.caretaker.shelterId ? 'shelter-fake-02' : 'shelter-fake-01' };
    expect((await call('GET', '/caretaker/incoming', {}, other)).body).toEqual([]);
  });

  it('a caretaker account without a shelter is refused', async () => {
    expect(await call('GET', '/caretaker/incoming', {}, { userId: 'care-x', groups: ['caretaker'] })).toMatchObject({ status: 403, body: { error: 'NO_SHELTER' } });
  });

  it('issues at most three codes per ticket, and only the hash is stored', async () => {
    const r = await assigned();
    const path = `/caretaker/tickets/${r.reportId}/code`;
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) codes.push(((await call('POST', path, {}, r.caretaker)).body as { code: string }).code);
    expect(await call('POST', path, {}, r.caretaker)).toMatchObject({ status: 429, body: { error: 'TOO_MANY_CODES' } });
    const t = await d.repo.getTicket(r.reportId);
    expect(JSON.stringify(t)).not.toContain(`"${codes[2]}"`);
  });
});

describe('holds during handoff', () => {
  it('the sweeper extends, not releases, a hold while the team is at the shelter door', async () => {
    const r = await assigned();
    await call('POST', `/volunteer/tickets/${r.reportId}/progress`, { to: 'awaiting_handoff' }, vol('vol-fake-asha'));
    clock.advance(24 * 60 * MIN);
    expect(await sweepExpiredHolds(d)).toBe(0);
    expect(d.repo.holds.get(r.reportId)!.expiresAt).toBe(clock.now() + 30 * MIN);
    expect((await d.repo.getTicket(r.reportId))!.status).toBe('awaiting_handoff');
  });
});

describe('report submission edge cases', () => {
  it('replaying a reportId with a different status token is refused', async () => {
    const r = await report();
    const again = await call('POST', '/reports', { reportId: r.reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now() });
    expect(again).toMatchObject({ status: 409, body: { error: 'REPORT_EXISTS' } });
  });

  it('a new report on a stale ticket sends it to a coordinator instead of reviving dispatch silently', async () => {
    const first = await report({ capturedAt: clock.now() - 31 * MIN });
    expect((await d.repo.getTicket(first.reportId))!.status).toBe('stale');
    const second = await report();
    expect((second.res.body as { reportId: string }).reportId).toBe(second.reportId);
    const t = await d.repo.getTicket(first.reportId);
    expect(t).toMatchObject({ status: 'escalated', escalationReason: 'STALE_RECONFIRMED', queue: 'P2', reportCount: 2 });
    expect(d.images.objects.has(`raw/${second.reportId}.jpg`)).toBe(false);
  });
});

describe('coordinator volunteer management', () => {
  it('approves with safe defaults: not verified, plain volunteer', async () => {
    expect((await call('POST', '/coordinator/volunteers/vol-fake-new/approve', {}, COORD)).body).toEqual({
      volunteerId: 'vol-fake-new',
      approved: true,
      verified: false,
      kind: 'volunteer',
      vehicleType: 'NONE',
    });
    expect((await call('POST', '/coordinator/volunteers/vol-fake-new/approve', { verified: true, kind: 'partner_vehicle' }, COORD)).body).toMatchObject({
      verified: true,
      kind: 'partner_vehicle',
    });
    expect((await call('POST', '/coordinator/volunteers/vol-fake-new/approve', { kind: 'admin' }, COORD)).body).toMatchObject({ kind: 'volunteer' });
  });

  it('returns 404 for an unknown volunteer and 403 for non-coordinators', async () => {
    expect((await call('POST', '/coordinator/volunteers/ghost/approve', {}, COORD)).status).toBe(404);
    expect((await call('POST', '/coordinator/volunteers/vol-fake-new/approve', {}, vol('vol-fake-asha'))).status).toBe(403);
  });

  it('lists volunteers and supply, all labelled as fake seed data', async () => {
    const vols = (await call('GET', '/coordinator/volunteers', {}, COORD)).body as { fakeSeed?: boolean; displayName: string }[];
    expect(vols.length).toBeGreaterThan(0);
    expect(vols.every((v) => v.fakeSeed && v.displayName.startsWith('[FAKE]'))).toBe(true);
    const supply = (await call('GET', `/coordinator/supply?bbox=${RANCHI_BBOX}`, {}, COORD)).body as { fakeSeed: boolean }[];
    expect(supply.length).toBeGreaterThan(0);
    expect(supply.every((s) => s.fakeSeed)).toBe(true);
  });
});

describe('workflow steps', () => {
  it('night: only verified volunteers are woken for a ticket', async () => {
    await call('POST', '/coordinator/volunteers/vol-fake-new/approve', { verified: false }, COORD);
    clock.t = ist(23);
    await report();
    const ids = d.notifier.sent.at(-1)!.volunteerIds;
    expect(ids).toContain('vol-fake-asha');
    expect(ids).not.toContain('vol-fake-new');
  });

  it('day: approved unverified volunteers are woken too', async () => {
    await call('POST', '/coordinator/volunteers/vol-fake-new/approve', { verified: false }, COORD);
    // Waves wake volunteers by rough area: the new volunteer's app shares its ~5 km cell first.
    await call('GET', `/volunteer/tickets?near=${ngeohash.encode(23.3441, 85.3096, 5)}`, {}, { userId: 'vol-fake-new', groups: ['volunteer'] });
    await report();
    expect(d.notifier.sent.at(-1)!.volunteerIds).toContain('vol-fake-new');
  });

  it('awaitAccept refuses a ticket that is no longer matching', async () => {
    const r = await assigned();
    await expect(awaitAcceptStep(d, r.reportId, 'tok')).rejects.toThrow('NOT_MATCHING');
  });

  it('escalate maps step-function timeouts to NO_TEAM_IN_TIME', async () => {
    const a = await report();
    await escalateStep(d, a.reportId, 'States.Timeout');
    expect(await d.repo.getTicket(a.reportId)).toMatchObject({ status: 'escalated', escalationReason: 'NO_TEAM_IN_TIME' });
  });

  it('escalate never stores arbitrary error text as the reason', async () => {
    const a = await report();
    await escalateStep(d, a.reportId, 'lat 23.3402 phone 98xxxxxx');
    expect(await d.repo.getTicket(a.reportId)).toMatchObject({ escalationReason: 'WORKFLOW_ERROR' });
    for (const name of ['TypeError', 'Lambda.ServiceException', 'States.TaskFailed']) {
      d = makeMemoryDeps({ clock }); // fresh state: a second report at the same spot would merge
      const b = await report();
      await escalateStep(d, b.reportId, name);
      expect(await d.repo.getTicket(b.reportId), name).toMatchObject({ escalationReason: 'WORKFLOW_ERROR' });
    }
  });

  it('escalating releases the supply hold and clears the task token', async () => {
    const r = await report();
    expect(d.repo.holds.has(r.reportId)).toBe(true);
    await escalateStep(d, r.reportId, undefined);
    const t = await d.repo.getTicket(r.reportId);
    expect(d.repo.holds.has(r.reportId)).toBe(false);
    expect(t).toMatchObject({ status: 'escalated', escalationReason: 'WORKFLOW_ERROR' });
    expect(t!.taskToken).toBeUndefined();
    expect(t!.supplyHold).toBeUndefined();
  });
});

describe('rule edge cases', () => {
  const vol1 = { volunteerId: 'a', verified: true, kind: 'volunteer' as const };

  it('night: nobody can accept a ticket that is already assigned', () => {
    expect(decideAccept({ night: true, current: 'assigned', acceptor: vol1 })).toEqual({ outcome: 'rejected', reason: 'NOT_ACCEPTING' });
    expect(decideAccept({ night: false, current: 'assigned', acceptor: vol1 })).toMatchObject({ outcome: 'rejected', reason: 'NOT_ACCEPTING' });
  });

  it('night: a pending second accept without a recorded first acceptor is refused', () => {
    expect(decideAccept({ night: true, current: 'pending_second_accept', acceptor: vol1 })).toEqual({ outcome: 'rejected', reason: 'NOT_ACCEPTING' });
  });

  const base: CleanTriage = {
    headcount: 1,
    landmarks: [],
    imageUsable: true,
    observations: { appearsUnresponsive: false, visibleInjury: false, noWarmCoverings: false, elderlyPresent: false, possibleMinor: false, traffickingIndicators: false },
  };
  const obs = (o: Partial<CleanTriage['observations']>) => ({ ...base, observations: { ...base.observations, ...o } });

  it('possible medical emergencies go to a coordinator at P0', () => {
    expect(decideRoute(obs({ appearsUnresponsive: true }), false)).toEqual({ kind: 'coordinator', queue: 'P0', reason: 'POSSIBLE_MEDICAL_EMERGENCY' });
    expect(decideRoute(obs({ visibleInjury: true }), false)).toMatchObject({ reason: 'POSSIBLE_MEDICAL_EMERGENCY' });
  });

  it('safeguarding outranks a medical emergency', () => {
    expect(decideRoute(obs({ appearsUnresponsive: true, traffickingIndicators: true }), false)).toMatchObject({ reason: 'SAFEGUARDING' });
  });

  it('unusable images or nobody seen need manual triage at P2', () => {
    expect(decideRoute({ ...base, imageUsable: false }, false)).toEqual({ kind: 'coordinator', queue: 'P2', reason: 'MANUAL_TRIAGE_NEEDED' });
    expect(decideRoute({ ...base, headcount: 0 }, false)).toMatchObject({ reason: 'MANUAL_TRIAGE_NEEDED' });
  });

  it('urgency rises with exposure and age', () => {
    expect(decideRoute(base, false)).toMatchObject({ kind: 'dispatch', urgency: 1 });
    expect(decideRoute(obs({ elderlyPresent: true }), false)).toMatchObject({ urgency: 2 });
    expect(decideRoute(obs({ noWarmCoverings: true, elderlyPresent: true }), false)).toMatchObject({ urgency: 3 });
  });
});

describe('geo-bounded reads (no whole-table fetches)', () => {
  const NEAR = geohash(RANCHI.lat, RANCHI.lng, 5);
  const MUMBAI_NEAR = geohash(19.076, 72.8777, 5);

  it('the volunteer inbox needs a coarse geohash-5 cell, not exact coordinates', async () => {
    await report();
    for (const near of [undefined, '23.3402,85.3006', 'tuhs', 'tuhsv9x', 'TUHSV']) {
      const q = near === undefined ? '' : `?near=${encodeURIComponent(near)}`;
      expect(await call('GET', `/volunteer/tickets${q}`, {}, vol('vol-fake-asha'))).toMatchObject({ status: 400, body: { error: 'NEAR_REQUIRED' } });
    }
    const list = (await call('GET', `/volunteer/tickets?near=${NEAR}`, {}, vol('vol-fake-asha'))).body as { distanceKm: number }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.distanceKm).toBeLessThanOrEqual(5);
  });

  it('a volunteer in another city does not see the ticket', async () => {
    await report();
    expect((await call('GET', `/volunteer/tickets?near=${MUMBAI_NEAR}`, {}, vol('vol-fake-asha'))).body).toEqual([]);
  });

  it('the live map returns only tickets in the viewport, and refuses missing or huge viewports', async () => {
    const r = await report();
    const inView = (await call('GET', `/coordinator/tickets?bbox=${RANCHI_BBOX}`, {}, COORD)).body as { ticketId: string }[];
    expect(inView.map((t) => t.ticketId)).toEqual([r.reportId]);
    expect((await call('GET', '/coordinator/tickets?bbox=18.9,72.7,19.3,73.1', {}, COORD)).body).toEqual([]);
    expect(await call('GET', '/coordinator/tickets', {}, COORD)).toMatchObject({ status: 400, body: { error: 'BBOX_REQUIRED' } });
    expect(await call('GET', '/coordinator/tickets?bbox=23.6302,85.4006,23.1302,84.9006', {}, COORD)).toMatchObject({ status: 400 });
    expect(await call('GET', '/coordinator/tickets?bbox=8,68,37,97', {}, COORD)).toMatchObject({ status: 400, body: { error: 'VIEWPORT_TOO_LARGE' } });
  });

  it('the live map never exposes the task token or raw image key', async () => {
    await report();
    const body = JSON.stringify((await call('GET', `/coordinator/tickets?bbox=${RANCHI_BBOX}`, {}, COORD)).body);
    expect(body).not.toMatch(/taskToken|rawImageKey|handoff"/);
  });

  it('the coordinator queue lists statewide tickets that need a human, whatever the map shows', async () => {
    const r = await report();
    await escalateStep(d, r.reportId, 'States.Timeout');
    const q = (await call('GET', '/coordinator/queue', {}, COORD)).body as { ticketId: string; status: string }[];
    expect(q).toEqual([expect.objectContaining({ ticketId: r.reportId, status: 'escalated' })]);
    expect((await call('GET', '/coordinator/queue', {}, vol('vol-fake-asha'))).status).toBe(403);
  });

  it('supply on the map is bounded by the viewport too', async () => {
    const ids = async (bbox: string) => ((await call('GET', `/coordinator/supply?bbox=${bbox}`, {}, COORD)).body as { itemId: string }[]).map((x) => x.itemId);
    const ranchi = await ids(RANCHI_BBOX);
    expect(ranchi).toContain('shelter-fake-01');
    expect(ranchi.some((id) => /jsr|dhn/.test(id))).toBe(false);
    expect((await ids('22.70,86.10,22.90,86.30')).sort()).toEqual(['blankets-fake-jsr', 'shelter-fake-jsr']); // Jamshedpur only
    expect((await ids('23.70,86.35,23.90,86.50')).sort()).toEqual(['blankets-fake-dhn', 'shelter-fake-dhn']); // Dhanbad only
    expect((await call('GET', '/coordinator/supply?bbox=18.9,72.7,19.3,73.1', {}, COORD)).body).toEqual([]);
  });

  it('closing a ticket removes it from the open-tickets index', async () => {
    const r = await assigned();
    expect((await d.repo.getTicket(r.reportId))!.openZone).toBe(geohash(RANCHI.lat, RANCHI.lng, 4));
    await call('POST', `/volunteer/tickets/${r.reportId}/close`, { outcome: 'declined' }, vol('vol-fake-asha'));
    expect((await d.repo.getTicket(r.reportId))!.openZone).toBeUndefined();
    expect(await call('GET', `/coordinator/tickets?bbox=${RANCHI_BBOX}`, {}, COORD)).toMatchObject({ body: [] });
  });

  it('matching skips supply that is closed for the night, and never reads supply outside the nearby zones', async () => {
    for (const s of d.repo.supply.values()) if (s.type === 'shelter_bed') s.active = false;
    const spy = vi.spyOn(d.repo, 'listSupplyInZones');
    const r = await report();
    expect((await d.repo.getTicket(r.reportId))!.supplyHold?.type).toBe('blanket_bundle');
    const [zones, opts] = spy.mock.calls[0]!;
    expect(zones).toHaveLength(9);
    expect(opts).toMatchObject({ dispatchableAt: clock.now() });
  });
});
