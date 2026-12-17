import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { route } from '../src/core/router.js';
import { BUDDY_INVITE_TTL_MS, MAX_BUDDY_JOIN_FAILS } from '../src/core/volunteer.js';
import { decideAccept } from '../src/lib/nightRule.js';

const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };

let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;
const call = (method: string, path: string, body: Record<string, unknown>, p?: Principal) => route(d, { method, path, body, principal: p, headers: {} });

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
});

function start(hour: number) {
  clock = new ManualClock(ist(hour));
  d = makeMemoryDeps({ clock });
}

async function report() {
  const reportId = randomUUID();
  await call('POST', '/reports/upload', { reportId });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now() });
  await d.workflow.lastRun;
  return reportId;
}

async function pair(a = 'vol-fake-asha', b = 'vol-fake-ravi') {
  const inv = await call('POST', '/volunteer/buddy/invite', {}, vol(a));
  expect(inv.status).toBe(200);
  const code = (inv.body as { code: string }).code;
  return call('POST', '/volunteer/buddy/join', { code }, vol(b));
}

describe('pairing', () => {
  beforeEach(() => start(14));

  it('a 6-digit code pairs two approved volunteers; each sees only the other name and vetting', async () => {
    const res = await pair();
    expect(res.body).toEqual({ paired: true, buddy: { displayName: '[FAKE] Asha', verified: true } });
    expect(d.repo.volunteers.get('vol-fake-asha')!.buddyId).toBe('vol-fake-ravi');
    expect(d.repo.volunteers.get('vol-fake-ravi')!.buddyId).toBe('vol-fake-asha');
    expect((await call('GET', '/volunteer/me', {}, vol('vol-fake-asha'))).body).toMatchObject({ buddy: { displayName: '[FAKE] Ravi', verified: true } });
    // The code is stored hashed only, and is single use.
    expect(JSON.stringify([...d.repo.invites.entries()])).not.toMatch(/"\d{6}"/);
  });

  it('a code works once, expires after 10 minutes, and never pairs you with yourself', async () => {
    const code = ((await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-asha'))).body as { code: string }).code;
    expect((await call('POST', '/volunteer/buddy/join', { code }, vol('vol-fake-asha'))).body).toEqual({ error: 'CODE_WRONG' });
    clock.advance(BUDDY_INVITE_TTL_MS);
    expect((await call('POST', '/volunteer/buddy/join', { code }, vol('vol-fake-ravi'))).body).toEqual({ error: 'CODE_WRONG' });

    const fresh = ((await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-asha'))).body as { code: string }).code;
    expect((await call('POST', '/volunteer/buddy/join', { code: fresh }, vol('vol-fake-ravi'))).status).toBe(200);
    expect((await call('POST', '/volunteer/buddy/join', { code: fresh }, vol('vol-fake-van'))).status).not.toBe(200);
  });

  it(`locks pairing after ${MAX_BUDDY_JOIN_FAILS} wrong codes (no brute force)`, async () => {
    await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-asha'));
    for (let i = 0; i < MAX_BUDDY_JOIN_FAILS; i++) {
      expect((await call('POST', '/volunteer/buddy/join', { code: '000000' }, vol('vol-fake-ravi'))).body).toEqual({ error: 'CODE_WRONG' });
    }
    expect((await call('POST', '/volunteer/buddy/join', { code: '000000' }, vol('vol-fake-ravi'))).status).toBe(429);
  });

  it('only approved volunteers can pair, and only when free', async () => {
    expect((await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-new'))).status).toBe(403);
    await pair();
    expect((await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-asha'))).body).toEqual({ error: 'ALREADY_PAIRED' });
  });

  it('pairs can leave, but not in the middle of a run', async () => {
    await pair();
    const id = await report();
    await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-asha'));
    expect((await call('POST', '/volunteer/buddy/leave', {}, vol('vol-fake-ravi'))).body).toEqual({ error: 'CANNOT_UNPAIR' });
    await call('POST', `/volunteer/tickets/${id}/close`, { outcome: 'declined' }, vol('vol-fake-asha'));
    expect((await call('POST', '/volunteer/buddy/leave', {}, vol('vol-fake-ravi'))).body).toEqual({ paired: false });
    expect(d.repo.volunteers.get('vol-fake-asha')!.buddyId).toBeUndefined();
  });

  it('pairing invites never show up as volunteers for coordinators', async () => {
    await call('POST', '/volunteer/buddy/invite', {}, vol('vol-fake-asha'));
    const list = (await call('GET', '/coordinator/volunteers', {}, COORD)).body as { volunteerId: string }[];
    expect(list.some((v) => v.volunteerId.startsWith('INVITE#'))).toBe(false);
    expect(list.length).toBeGreaterThan(0);
  });
});

describe('a pair accepts as one unit', () => {
  it('night: a verified pair is assigned at once, both claimed in one atomic write', async () => {
    start(23);
    await pair();
    const id = await report();
    const transition = vi.spyOn(d.repo, 'transition');
    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-ravi'))).body).toEqual({ status: 'assigned' });
    const accept = transition.mock.calls.find((c) => c[0].to === 'assigned')![0];
    expect(accept.claimVolunteers!.sort()).toEqual(['vol-fake-asha', 'vol-fake-ravi']);
    expect((await d.repo.getTicket(id))!.team!.sort()).toEqual(['vol-fake-asha', 'vol-fake-ravi']);
    expect(d.repo.volunteers.get('vol-fake-asha')!.activeTicketId).toBe(id);
    expect((await d.repo.listEvents(id)).map((e) => e.reasonCode)).toContain('PAIR_ACCEPT');
  });

  it('night: a pair with an unverified member is refused (the two-person rule is not relaxed)', async () => {
    start(23);
    await call('POST', '/coordinator/volunteers/vol-fake-new/approve', { verified: false }, COORD);
    await pair('vol-fake-asha', 'vol-fake-new');
    const id = await report();
    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ error: 'PAIR_NOT_VERIFIED' });
    expect((await d.repo.getTicket(id))!.status).toBe('matching');
  });

  it('if the buddy is already busy, the pair cannot accept (no half a team)', async () => {
    start(14);
    await pair();
    const id = await report();
    d.repo.volunteers.get('vol-fake-ravi')!.activeTicketId = 'other';
    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-asha'))).body).toEqual({ error: 'BUDDY_BUSY' });
  });
});

describe('decideAccept with a buddy', () => {
  const a = { volunteerId: 'a', kind: 'volunteer' as const, verified: true };
  const b = { volunteerId: 'b', kind: 'volunteer' as const, verified: true };
  it('day or night, an open ticket goes to the pair as one team', () => {
    expect(decideAccept({ night: false, current: 'matching', acceptor: a, buddy: b })).toEqual({ outcome: 'assigned', team: ['a', 'b'] });
    expect(decideAccept({ night: true, current: 'matching', acceptor: a, buddy: b })).toEqual({ outcome: 'assigned', team: ['a', 'b'] });
  });
  it('refuses an unverified pair at night, and a ticket already waiting on a second accept', () => {
    expect(decideAccept({ night: true, current: 'matching', acceptor: a, buddy: { ...b, verified: false } })).toEqual({ outcome: 'rejected', reason: 'PAIR_NOT_VERIFIED' });
    expect(decideAccept({ night: true, current: 'pending_second_accept', firstAcceptorId: 'z', acceptor: a, buddy: b })).toEqual({
      outcome: 'rejected',
      reason: 'PAIR_NEEDS_OPEN_TICKET',
    });
  });
});
