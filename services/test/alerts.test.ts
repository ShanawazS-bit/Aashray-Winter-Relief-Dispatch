import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { randomBytes, randomUUID } from 'node:crypto';
import { mockClient } from 'aws-sdk-client-mock';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LogNotifier } from '../src/adapters/aws/services.js';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { escalateStep } from '../src/core/pipeline.js';
import { route } from '../src/core/router.js';

const RANCHI = { lat: 23.3441, lng: 85.3096 };
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };
let JPEG: Uint8Array;
let d: MemoryDeps;
let clock: ManualClock;

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
});
beforeEach(() => {
  clock = new ManualClock(Date.UTC(2026, 11, 17, 8));
  d = makeMemoryDeps({ clock });
});

async function report(extra: Record<string, unknown> = {}, at = RANCHI) {
  const reportId = randomUUID();
  await route(d, { method: 'POST', path: '/reports/upload', body: { reportId }, headers: {} });
  await d.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  await route(d, { method: 'POST', path: '/reports', body: { reportId, statusToken: randomBytes(32).toString('base64url'), ...at, capturedAt: clock.now(), ...extra }, headers: {} });
  await d.workflow.lastRun;
  return reportId;
}
const queue = async (q?: string) => {
  const r = await route(d, { method: 'GET', path: '/coordinator/queue', query: q ? { queue: q } : {}, body: {}, principal: COORD, headers: {} });
  return r;
};

describe('P0 / P2 split', () => {
  it('a child report goes to P0 with an alert, never to volunteers', async () => {
    const id = await report({ childConcern: true });
    expect(d.notifier.alerts).toEqual([{ queue: 'P0', ticketId: id, reasonCode: 'SAFEGUARDING' }]);
    expect(d.notifier.sent).toEqual([]);
    const p0 = (await queue('P0')).body as { ticketId: string; helplines?: unknown[] }[];
    expect(p0.map((t) => t.ticketId)).toEqual([id]);
    expect((await queue('P2')).body).toEqual([]);
  });

  it('a routine escalation goes to P2 with an alert', async () => {
    const id = await report();
    await escalateStep(d, id, 'States.Timeout');
    expect(d.notifier.alerts.at(-1)).toEqual({ queue: 'P2', ticketId: id, reasonCode: 'NO_TEAM_IN_TIME' });
    expect(((await queue('P2')).body as { ticketId: string }[]).map((t) => t.ticketId)).toEqual([id]);
    expect((await queue('P0')).body).toEqual([]);
  });

  it('a P0 ticket is never pushed out of its queue by many newer P2 tickets', async () => {
    const child = await report({ childConcern: true });
    for (let i = 0; i < 120; i++) {
      clock.advance(1000);
      const t = { ...(await d.repo.getTicket(child))!, ticketId: randomUUID(), queue: 'P2' as const, safeguarding: false, createdAt: clock.now() };
      d.repo.tickets.set(t.ticketId, t);
    }
    expect(((await queue('P0')).body as { ticketId: string }[]).map((t) => t.ticketId)).toEqual([child]);
  });

  it('a failed alert never undoes the escalation', async () => {
    d.notifier.failAlerts = true;
    const id = await report({ childConcern: true });
    expect((await d.repo.getTicket(id))!).toMatchObject({ status: 'escalated', queue: 'P0' });
  });

  it('rejects an unknown queue name', async () => {
    expect((await queue('P1')).status).toBe(400);
  });
});

describe('SNS alert adapter', () => {
  const sns = mockClient(SNSClient);
  beforeEach(() => sns.reset());

  it('publishes to the topic for that queue, with no location or personal data', async () => {
    sns.on(PublishCommand).resolves({ MessageId: 'm' });
    const n = new LogNotifier({ P0: 'arn:p0', P2: 'arn:p2' }, new SNSClient({ region: 'ap-southeast-2' }));
    await n.alertCoordinators('P0', 'tkt-1', 'SAFEGUARDING');
    await n.alertCoordinators('P2', 'tkt-2', 'NO_SUPPLY');
    const calls = sns.commandCalls(PublishCommand).map((c) => c.args[0].input);
    expect(calls.map((c) => c.TopicArn)).toEqual(['arn:p0', 'arn:p2']);
    expect(calls[0]!.Message).toContain('tkt-1');
    expect(calls[0]!.Message).toContain('1098');
    for (const c of calls) {
      expect(c.Message).not.toMatch(/\d+\.\d{3,}/); // no coordinates
      expect(c.PhoneNumber).toBeUndefined(); // never a direct SMS
      expect(c.Subject!.length).toBeLessThanOrEqual(100);
    }
  });

  it('without a topic it only logs', async () => {
    await new LogNotifier({}, new SNSClient({ region: 'ap-southeast-2' })).alertCoordinators('P2', 't', 'X');
    expect(sns.commandCalls(PublishCommand)).toHaveLength(0);
  });
});
