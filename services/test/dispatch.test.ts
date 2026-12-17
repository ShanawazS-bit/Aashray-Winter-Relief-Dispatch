import { ConflictException, CreateScheduleCommand, DeleteScheduleCommand, ResourceNotFoundException, SchedulerClient } from '@aws-sdk/client-scheduler';
import { randomBytes, randomUUID } from 'node:crypto';
import { mockClient } from 'aws-sdk-client-mock';
import { Jimp } from 'jimp';
import ngeohash from 'ngeohash';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { atExpression, scheduleName, SchedulerTimers } from '../src/adapters/aws/schedulerTimers.js';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { noMovementTimerName, NO_MOVEMENT_MS, ON_SHIFT_MS, WAVE_GAP_MS, waveTimerName } from '../src/core/dispatch.js';
import type { Volunteer } from '../src/core/ports.js';
import { route } from '../src/core/router.js';
import { handler as timerHandler } from '../src/handlers/timers.js';

const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });

let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
});

/** 20 fake on-shift volunteers, v00 closest to the report, each ~1 km further out. */
function crowd(opts: { verified?: (i: number) => boolean } = {}): string[] {
  d.repo.volunteers.clear();
  const ids: string[] = [];
  for (let i = 0; i < 20; i++) {
    const cell = ngeohash.encode(RANCHI.lat + i * 0.009, RANCHI.lng, 5);
    const v: Volunteer = {
      volunteerId: `v${String(i).padStart(2, '0')}`,
      displayName: `[FAKE] Volunteer ${i}`,
      approved: true,
      verified: opts.verified ? opts.verified(i) : true,
      kind: 'volunteer',
      fakeSeed: true,
      areaCell: cell,
      areaZone: cell.slice(0, 4),
      areaSeenAt: clock.now(),
    };
    d.repo.volunteers.set(v.volunteerId, v);
    ids.push(v.volunteerId);
  }
  return ids;
}

async function report() {
  const reportId = randomUUID();
  await route(d, { method: 'POST', path: '/reports/upload', body: { reportId }, headers: {} });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  await route(d, { method: 'POST', path: '/reports', body: { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now() }, headers: {} });
  await d.workflow.lastRun;
  return reportId;
}

const pinged = () => d.notifier.sent.flatMap((s) => s.volunteerIds);
const call = (method: string, path: string, body: Record<string, unknown>, p: Principal) => route(d, { method, path, body, principal: p, headers: {} });

beforeEach(() => {
  clock = new ManualClock(ist(14));
  d = makeMemoryDeps({ clock });
});

describe('wave dispatch', () => {
  it('wave 1 wakes the closest 5; 90 s later wave 2 wakes the next 10; nobody else, nobody twice', async () => {
    const ids = crowd();
    const id = await report();
    expect(pinged()).toEqual(ids.slice(0, 5));
    const t = (await d.repo.getTicket(id))!;
    expect(t.wave).toBe(1);
    expect(d.timers.pending.get(waveTimerName(t, 2))).toMatchObject({ at: clock.now() + WAVE_GAP_MS });

    clock.advance(WAVE_GAP_MS - 1000);
    expect(await d.timers.runDue(clock.now())).toBe(0); // not yet
    clock.advance(1000);
    expect(await d.timers.runDue(clock.now())).toBe(1);
    expect(pinged()).toEqual(ids.slice(0, 15));
    expect([...d.timers.pending.keys()].some((k) => k.startsWith('wave-'))).toBe(false); // no third wave
  });

  it('a timer that fires twice (Scheduler is at-least-once) never pings twice', async () => {
    crowd();
    const id = await report();
    const { onTimer } = await import('../src/core/dispatch.js');
    await onTimer(d, { kind: 'wave', ticketId: id, wave: 2 });
    await onTimer(d, { kind: 'wave', ticketId: id, wave: 2 });
    await onTimer(d, { kind: 'wave', ticketId: id, wave: 1 });
    expect(pinged()).toHaveLength(15);
    expect(new Set(pinged()).size).toBe(15);
    expect((await d.repo.getTicket(id))!.wave).toBe(2);
  });

  it('no second wave once a team has accepted', async () => {
    crowd();
    const id = await report();
    await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('v03'));
    clock.advance(WAVE_GAP_MS);
    await d.timers.runDue(clock.now());
    expect(pinged()).toHaveLength(5);
  });

  it('at night only verified volunteers are woken', async () => {
    clock = new ManualClock(ist(23));
    d = makeMemoryDeps({ clock });
    const ids = crowd({ verified: (i) => i % 2 === 1 });
    await report();
    expect(pinged()).toEqual(ids.filter((_, i) => i % 2 === 1).slice(0, 5));
  });

  it('skips volunteers off shift (area not seen for 12 h) or in another city', async () => {
    const ids = crowd();
    d.repo.volunteers.get(ids[0]!)!.areaSeenAt = clock.now() - ON_SHIFT_MS - 1;
    const mumbai = ngeohash.encode(19.076, 72.8777, 5);
    Object.assign(d.repo.volunteers.get(ids[1]!)!, { areaCell: mumbai, areaZone: mumbai.slice(0, 4) });
    await report();
    expect(pinged()).toEqual(ids.slice(2, 7));
  });

  it('the inbox records only the rough ~5 km cell, at most every few minutes', async () => {
    const setArea = vi.spyOn(d.repo, 'setVolunteerArea');
    const near = ngeohash.neighbor(d.repo.volunteers.get('vol-fake-ravi')!.areaCell!, [1, 0]); // a cell Ravi is not in yet
    await route(d, { method: 'GET', path: '/volunteer/tickets', query: { near }, body: {}, principal: vol('vol-fake-ravi'), headers: {} });
    await route(d, { method: 'GET', path: '/volunteer/tickets', query: { near }, body: {}, principal: vol('vol-fake-ravi'), headers: {} });
    expect(setArea).toHaveBeenCalledTimes(1);
    expect(d.repo.volunteers.get('vol-fake-ravi')).toMatchObject({ areaCell: near, areaZone: near.slice(0, 4) });
  });
});

describe('20-minute no-movement timer', () => {
  async function assigned() {
    crowd();
    const id = await report();
    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('v00'))).body).toMatchObject({ status: 'assigned' });
    return id;
  }

  it('no movement: the team and the bed are released and the ticket is matched again', async () => {
    const id = await assigned();
    const before = (await d.repo.getTicket(id))!;
    const firstHold = d.repo.holds.get(id)!.itemId;
    expect(d.timers.pending.has(noMovementTimerName(before))).toBe(true);

    clock.advance(NO_MOVEMENT_MS);
    await d.timers.runDue(clock.now());
    await d.workflow.lastRun;

    const t = (await d.repo.getTicket(id))!;
    expect(t.status).toBe('matching');
    expect(t.dispatchAttempt).toBe(before.dispatchAttempt + 1);
    expect(t.team).toBeUndefined();
    expect(d.repo.volunteers.get('v00')!.activeTicketId).toBeUndefined();
    expect(d.repo.holds.get(id)?.itemId).toBe(firstHold); // released, then held again by the new match
    expect((await d.repo.listEvents(id)).map((e) => e.reasonCode)).toContain('NO_MOVEMENT_REQUEUE');
    // The re-queue sends a fresh first wave, so the released volunteer may be asked again.
    expect(t.wave).toBe(1);
  });

  it('going en route deletes the timer, and a late copy of it does nothing', async () => {
    const id = await assigned();
    const t = (await d.repo.getTicket(id))!;
    await call('POST', `/volunteer/tickets/${id}/progress`, { to: 'en_route' }, vol('v00'));
    expect(d.timers.pending.has(noMovementTimerName(t))).toBe(false);
    const { requeueIfNoMovement } = await import('../src/core/dispatch.js');
    expect(await requeueIfNoMovement(d, id, t.version)).toBe(false);
    expect((await d.repo.getTicket(id))!.status).toBe('en_route');
  });

  it('any activity (for example the caretaker issuing a code) also stops it', async () => {
    const id = await assigned();
    const t = (await d.repo.getTicket(id))!;
    await d.repo.updateIfVersion(id, t.version, { handoffCodesIssued: 1 }, clock.now());
    clock.advance(NO_MOVEMENT_MS);
    await d.timers.runDue(clock.now());
    expect((await d.repo.getTicket(id))!.status).toBe('assigned');
  });
});

describe('timer handler input', () => {
  it('rejects anything but a ticket id and a number', async () => {
    await expect(timerHandler({} as never)).rejects.toThrow('bad timer input');
    await expect(timerHandler({ kind: 'wave', ticketId: 'x' } as never)).rejects.toThrow('bad timer input');
    await expect(timerHandler({ kind: 'nope', ticketId: randomUUID() } as never)).rejects.toThrow('bad timer input');
    await expect(timerHandler({ kind: 'wave', ticketId: randomUUID(), wave: 1.5 } as never)).rejects.toThrow('bad timer input');
  });
});

describe('EventBridge Scheduler adapter', () => {
  const sch = mockClient(SchedulerClient);
  beforeEach(() => sch.reset());
  const timers = () => new SchedulerTimers('wrd-timers', 'arn:aws:lambda:ap-southeast-2:1:function:timer', 'arn:aws:iam::1:role/sched', new SchedulerClient({ region: 'ap-southeast-2' }));

  it('creates a one-time UTC schedule that deletes itself, with only the payload as input', async () => {
    sch.on(CreateScheduleCommand).resolves({ ScheduleArn: 'arn' });
    const id = randomUUID();
    await timers().set(`wave-${id}-0-2`, Date.UTC(2026, 11, 17, 16, 30, 0, 400), { kind: 'wave', ticketId: id, wave: 2 });
    expect(sch.commandCalls(CreateScheduleCommand)[0]!.args[0].input).toEqual({
      Name: `wave-${id}-0-2`,
      GroupName: 'wrd-timers',
      ScheduleExpression: 'at(2026-12-17T16:30:01)', // rounded up: never early
      ScheduleExpressionTimezone: 'UTC',
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: 'arn:aws:lambda:ap-southeast-2:1:function:timer',
        RoleArn: 'arn:aws:iam::1:role/sched',
        Input: JSON.stringify({ kind: 'wave', ticketId: id, wave: 2 }),
        RetryPolicy: { MaximumRetryAttempts: 3 },
      },
    });
  });

  it('set and clear are idempotent; other errors surface', async () => {
    sch.on(CreateScheduleCommand).rejects(new ConflictException({ Message: 'exists', message: 'exists', $metadata: {} }));
    await expect(timers().set('a', 0, { kind: 'wave', ticketId: 't', wave: 2 })).resolves.toBeUndefined();
    sch.on(DeleteScheduleCommand).rejects(new ResourceNotFoundException({ Message: 'gone', message: 'gone', $metadata: {} }));
    await expect(timers().clear('a')).resolves.toBeUndefined();
    sch.on(DeleteScheduleCommand).rejects(new Error('throttled'));
    await expect(timers().clear('a')).rejects.toThrow('throttled');
  });

  it('names fit Scheduler rules (1-64 of [0-9a-zA-Z-_.]) and at() is second-precise', () => {
    expect(scheduleName(`nomove-${randomUUID()}-12`).length).toBeLessThanOrEqual(64);
    expect(scheduleName('a b/c')).toBe('a-b-c');
    expect(() => scheduleName('x'.repeat(65))).toThrow();
    expect(atExpression(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe('at(2026-01-02T03:04:05)');
  });
});
