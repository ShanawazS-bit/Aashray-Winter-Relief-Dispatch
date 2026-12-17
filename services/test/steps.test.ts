/**
 * Workflow steps one at a time. Step Functions retries a step after a timeout or a Lambda
 * service error, so every step must be safe to run twice and must not double-claim anything.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import { blurStep, escalate, matchStep, sweepExpiredHolds, triageStep } from '../src/core/pipeline.js';
import type { Workflow } from '../src/core/ports.js';
import { route } from '../src/core/router.js';

const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };

let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;
const started: string[] = [];

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
});

beforeEach(() => {
  clock = new ManualClock(ist(14));
  d = makeMemoryDeps({ clock });
  started.length = 0;
  // Record starts but run nothing: each test drives the steps itself.
  (d as { workflow: Workflow }).workflow = { start: async (id) => void started.push(id), sendSuccess: async () => {} };
});

/** A submitted report whose workflow has not run yet (status received, raw image present). */
async function received() {
  const reportId = randomUUID();
  await route(d, { method: 'POST', path: '/reports/upload', body: { reportId }, headers: {} });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  await route(d, { method: 'POST', path: '/reports', body: { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now() }, headers: {} });
  expect(started).toContain(reportId);
  return reportId;
}

describe('every step is safe to retry', () => {
  it('blur twice: the second run does not call Rekognition again or re-read the deleted raw image', async () => {
    const id = await received();
    const detect = vi.spyOn(d.detector, 'detect');
    expect(await blurStep(d, id)).toEqual({ next: 'continue' });
    expect(await blurStep(d, id)).toEqual({ next: 'continue' });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(d.images.objects.has(`raw/${id}.jpg`)).toBe(false);
  });

  it('blur after the ticket has moved on stops quietly', async () => {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    expect(await blurStep(d, id)).toEqual({ next: 'stop' });
  });

  it('blur with no raw image fails (a coordinator takes it)', async () => {
    const id = await received();
    await d.repo.updateIfVersion(id, (await d.repo.getTicket(id))!.version, {}, clock.now(), ['rawImageKey']);
    await expect(blurStep(d, id)).rejects.toMatchObject({ name: 'BLUR_FAILED' });
  });

  it('triage twice: one TRIAGED event, same result', async () => {
    const id = await received();
    await blurStep(d, id);
    expect(await triageStep(d, id)).toEqual({ next: 'continue' });
    expect(await triageStep(d, id)).toEqual({ next: 'continue' });
    expect((await d.repo.listEvents(id)).filter((e) => e.reasonCode === 'TRIAGED')).toHaveLength(1);
  });

  it('triage never runs without a blurred image', async () => {
    const id = await received();
    await expect(triageStep(d, id)).rejects.toMatchObject({ name: 'NO_BLURRED_IMAGE' });
  });

  it('match twice: one hold, stock decremented once', async () => {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    expect(await matchStep(d, id)).toEqual({ next: 'continue' });
    const { itemId } = d.repo.holds.get(id)!;
    const after = d.repo.supply.get(itemId)!.available;
    expect(await matchStep(d, id)).toEqual({ next: 'continue' });
    expect(d.repo.supply.get(itemId)!.available).toBe(after);
    expect([...d.repo.holds.keys()]).toEqual([id]);
  });

  it('a step for a ticket that does not exist fails loudly', async () => {
    await expect(matchStep(d, randomUUID())).rejects.toMatchObject({ name: 'TICKET_MISSING' });
  });
});

describe('matching edge cases', () => {
  async function triaged() {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    return id;
  }

  it('a ticket flagged for safeguarding after triage (a duplicate report) still never dispatches', async () => {
    const id = await triaged();
    const t = (await d.repo.getTicket(id))!;
    await d.repo.updateIfVersion(id, t.version, { safeguarding: true }, clock.now());
    expect(await matchStep(d, id)).toEqual({ next: 'stop' });
    expect(await d.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'SAFEGUARDING', queue: 'P0' });
    expect(d.repo.holds.has(id)).toBe(false);
  });

  it('when the best match is taken by another ticket, the next one is held', async () => {
    const id = await triaged();
    const hold = vi.spyOn(d.repo, 'holdSupply');
    hold.mockResolvedValueOnce(false); // someone else got there first
    expect(await matchStep(d, id)).toEqual({ next: 'continue' });
    expect(hold.mock.calls.length).toBe(2);
    expect(hold.mock.calls[1]![0]).not.toBe(hold.mock.calls[0]![0]);
    expect((await d.repo.getTicket(id))!.supplyHold!.itemId).toBe(hold.mock.calls[1]![0]);
  });

  it('losing the ticket update race after holding releases the hold (no stranded beds)', async () => {
    const id = await triaged();
    vi.spyOn(d.repo, 'transition').mockResolvedValueOnce(undefined);
    await expect(matchStep(d, id)).rejects.toMatchObject({ name: 'CONCURRENT_UPDATE' });
    expect(d.repo.holds.has(id)).toBe(false);
    const total = [...d.repo.supply.values()].reduce((n, s) => n + s.available, 0);
    const fresh = makeMemoryDeps({ clock });
    expect(total).toBe([...fresh.repo.supply.values()].reduce((n, s) => n + s.available, 0));
  });

  it('a missing triage headcount is treated as one person', async () => {
    const id = await triaged();
    const t = (await d.repo.getTicket(id))!;
    await d.repo.updateIfVersion(id, t.version, {}, clock.now(), ['triage']);
    await matchStep(d, id);
    expect(d.repo.holds.get(id)!.quantity).toBe(1);
  });
});

describe('escalate', () => {
  it('retries when it loses a race with another update, then escalates', async () => {
    const id = await received();
    const real = d.repo.transition.bind(d.repo);
    vi.spyOn(d.repo, 'transition').mockResolvedValueOnce(undefined).mockImplementation(real);
    await escalate(d, id, 'TEST', 'P2');
    expect(await d.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'TEST' });
  });

  it('does nothing to a ticket that is already closed', async () => {
    const id = await received();
    const t = (await d.repo.getTicket(id))!;
    await d.repo.transition({ ticketId: id, from: [t.status], to: 'closed_by_coordinator', event: { actorRole: 'coordinator', actorPseudoId: 'c', reasonCode: 'X' }, nowMs: clock.now() });
    expect(await escalate(d, id, 'LATE', 'P2')).toBe(false);
    expect((await d.repo.getTicket(id))!.status).toBe('closed_by_coordinator');
  });
});

describe('hold sweeper', () => {
  it('releases a stranded hold whose ticket is already closed or escalated', async () => {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    await matchStep(d, id);
    const t = (await d.repo.getTicket(id))!;
    // The ticket was closed without settling its hold (e.g. a crash between the two writes).
    await d.repo.transition({ ticketId: id, from: [t.status], to: 'closed_by_coordinator', event: { actorRole: 'coordinator', actorPseudoId: 'c', reasonCode: 'X' }, nowMs: clock.now() });
    expect(d.repo.holds.has(id)).toBe(true);
    clock.advance(24 * 60 * 60_000);
    expect(await sweepExpiredHolds(d)).toBe(1);
    expect(d.repo.holds.has(id)).toBe(false);
  });

  it('is idempotent: a second sweep finds nothing', async () => {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    await matchStep(d, id);
    clock.advance(24 * 60 * 60_000);
    expect(await sweepExpiredHolds(d)).toBe(1);
    expect(await sweepExpiredHolds(d)).toBe(0);
  });
});

describe('match: Cedar decides, Amazon Location orders', () => {
  async function triaged() {
    const id = await received();
    await blurStep(d, id);
    await triageStep(d, id);
    return id;
  }

  it('an unreachable policy service fails closed: nothing is held, a coordinator decides', async () => {
    const id = await triaged();
    d.policy.fail = true;
    await expect(matchStep(d, id)).rejects.toMatchObject({ name: 'POLICY_UNAVAILABLE' });
    expect(d.repo.holds.has(id)).toBe(false);
  });

  it('supply Cedar refuses is never held, even when the code checks pass', async () => {
    const id = await triaged();
    let refused = '';
    const real = d.policy.allowed.bind(d.policy);
    vi.spyOn(d.policy, 'allowed').mockImplementation(async (t, cands, now) => {
      const out = await real(t, cands, now);
      refused = cands[0]!.item.itemId;
      return out.map((v, i) => (i === 0 ? false : v));
    });
    await matchStep(d, id);
    expect(d.repo.holds.get(id)!.itemId).not.toBe(refused);
  });

  it('routing down still matches, by straight line', async () => {
    const id = await triaged();
    d.routes.fail = true;
    expect(await matchStep(d, id)).toEqual({ next: 'continue' });
    expect(d.repo.holds.has(id)).toBe(true);
  });

  it('the fastest bed by road wins over a nearer one by straight line', async () => {
    const id = await triaged();
    const pick = d.repo.supply.get('shelter-fake-02')!; // Sarai Kale Khan: not the nearest by straight line
    vi.spyOn(d.routes, 'travel').mockImplementation(async (_o, dests) => dests.map((x) => ({ meters: 1000, seconds: (x as { itemId?: string }).itemId === pick.itemId ? 60 : 3600 })));
    await matchStep(d, id);
    expect(d.repo.holds.get(id)!.itemId).toBe(pick.itemId);
  });
});

describe('food past its pickup window is never dispatched (checked at the food check and at matching)', () => {
  const DONOR = { userId: 'donor-fake-1', groups: ['donor' as const] };
  async function listed() {
    const listingId = randomUUID();
    await d.images.put(`raw/${listingId}.jpg`, JPEG, 'image/jpeg');
    const r = await route(d, {
      method: 'POST',
      path: '/donor/listings',
      principal: DONOR,
      headers: {},
      body: { listingId, packaging: 'INDIVIDUAL_PACKS', portions: 10, pickupName: '[FAKE] Hall', ...RANCHI },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(started).toContain(listingId);
    return listingId;
  }

  it('at the food check: the workflow waited past the window, so it goes to a coordinator', async () => {
    const id = await listed();
    expect(await blurStep(d, id)).toEqual({ next: 'continue' });
    clock.advance(3 * 3600_000); // the whole placeholder window
    expect(await triageStep(d, id)).toEqual({ next: 'stop' });
    expect(await d.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'FOOD_TOO_OLD' });
  });

  it('at matching: checked food that reaches the window before a match is not held or sent', async () => {
    const id = await listed();
    await blurStep(d, id);
    expect(await triageStep(d, id)).toEqual({ next: 'continue' });
    clock.advance(3 * 3600_000);
    const meals = [...d.repo.supply.values()].filter((i) => i.type === 'meal_point').map((i) => i.available);
    expect(await matchStep(d, id)).toEqual({ next: 'stop' });
    expect(await d.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'FOOD_TOO_OLD' });
    expect([...d.repo.supply.values()].filter((i) => i.type === 'meal_point').map((i) => i.available)).toEqual(meals);
  });
});
