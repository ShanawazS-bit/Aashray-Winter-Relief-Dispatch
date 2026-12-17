/**
 * DynamoDB integration: the real DynamoRepo against DynamoDB Local (AWS's official local engine),
 * with tables created from the CDK template so keys and indexes match what is deployed.
 * Proves the conditional writes, transactions, sparse indexes and paging work on a real engine,
 * then runs the whole report → accept → close loop with DynamoDB behind it.
 *
 * Skipped unless DynamoDB Local answers at DYNAMODB_ENDPOINT (default http://127.0.0.1:8000).
 * Start it with `npm run ddb:local` (see scripts/ddb-local.mjs).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, ListTablesCommand, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Jimp } from 'jimp';
import ngeohash from 'ngeohash';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DispatchStack } from '../../../infra/lib/dispatch-stack.js';
import { DynamoRepo, type Tables } from '../../src/adapters/aws/dynamoRepo.js';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../../src/adapters/memory/deps.js';
import type { Principal } from '../../src/core/auth.js';
import type { Repo, Ticket } from '../../src/core/ports.js';
import type { TicketState } from '../../src/lib/states.js';
import { route } from '../../src/core/router.js';
import { geohash, ZONE_PRECISION } from '../../src/lib/geo.js';
import { seedSupplyRows, seedVolunteers } from '../../src/seed.js';

const ENDPOINT = process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8000';
const client = new DynamoDBClient({ endpoint: ENDPOINT, region: 'ap-south-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' }, maxAttempts: 1 });
const doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });

async function reachable() {
  try {
    await client.send(new ListTablesCommand({ Limit: 1 }), { abortSignal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}
const available = await reachable();

const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });

/** Table definitions straight from the CDK stack, keyed by logical name (Tickets, Supply, ...). */
function tableDefsFromStack(): Record<keyof Tables, Omit<CreateTableCommandInput, 'TableName'>> {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new DispatchStack(app, 'DdbTest', {
    env: { region: 'ap-south-1', account: '111111111111' },
    bedrockModelId: 'global.amazon.nova-2-lite-v1:0',
    bedrockFoundationModel: 'amazon.nova-2-lite-v1:0',
    webOrigins: ['http://localhost:5173'],
    handoffCodeDigits: 6,
    acceptWaitMinutes: 15,
    createGuardrail: false,
  });
  const res = (Template.fromStack(stack).toJSON() as { Resources: Record<string, { Type: string; Properties: Record<string, unknown> }> }).Resources;
  const out: Record<string, Omit<CreateTableCommandInput, 'TableName'>> = {};
  for (const [id, r] of Object.entries(res)) {
    if (r.Type !== 'AWS::DynamoDB::Table') continue;
    const name = (['Tickets', 'Supply', 'Volunteers', 'Events'] as const).find((n) => id.startsWith(n))!;
    const p = r.Properties as Pick<CreateTableCommandInput, 'KeySchema' | 'AttributeDefinitions' | 'GlobalSecondaryIndexes'>;
    out[name.toLowerCase()] = {
      KeySchema: p.KeySchema,
      AttributeDefinitions: p.AttributeDefinitions,
      BillingMode: 'PAY_PER_REQUEST',
      ...(p.GlobalSecondaryIndexes && {
        GlobalSecondaryIndexes: p.GlobalSecondaryIndexes.map((g) => ({ IndexName: g.IndexName, KeySchema: g.KeySchema, Projection: g.Projection ?? { ProjectionType: 'ALL' } })),
      }),
    };
  }
  return out as Record<keyof Tables, Omit<CreateTableCommandInput, 'TableName'>>;
}

let defs: ReturnType<typeof tableDefsFromStack>;
let tables: Tables;
let repo: DynamoRepo;
let JPEG: Uint8Array;

async function freshTables() {
  const run = randomBytes(4).toString('hex');
  tables = { tickets: `Tickets-${run}`, supply: `Supply-${run}`, volunteers: `Volunteers-${run}`, events: `Events-${run}` };
  for (const k of Object.keys(tables) as (keyof Tables)[]) await client.send(new CreateTableCommand({ TableName: tables[k], ...defs[k] }));
  repo = new DynamoRepo(tables, client);
  for (const row of seedSupplyRows(ist(14))) await doc.send(new PutCommand({ TableName: tables.supply, Item: row }));
  for (const v of seedVolunteers()) await doc.send(new PutCommand({ TableName: tables.volunteers, Item: v }));
}

async function dropTables() {
  for (const t of Object.values(tables ?? {})) await client.send(new DeleteTableCommand({ TableName: t })).catch(() => undefined);
}

describe.skipIf(!available)('DynamoRepo on DynamoDB Local', () => {
  beforeAll(async () => {
    defs = tableDefsFromStack();
    JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
  }, 120_000);
  beforeEach(async () => {
    await dropTables();
    await freshTables();
  });
  afterAll(dropTables);

  const ticket = (over: Partial<Ticket> = {}): Ticket => {
    const id = randomUUID();
    return {
      ticketId: id,
      status: 'received',
      version: 0,
      ...RANCHI,
      geohash7: geohash(RANCHI.lat, RANCHI.lng, 7),
      geohash6: geohash(RANCHI.lat, RANCHI.lng, 6),
      openZone: geohash(RANCHI.lat, RANCHI.lng, ZONE_PRECISION),
      baseConfidence: 'high',
      capturedAt: ist(14),
      lastConfirmedAt: ist(14),
      createdAt: ist(14),
      updatedAt: ist(14),
      reportCount: 1,
      priority: 0,
      reporterFlaggedChild: false,
      safeguarding: false,
      dispatchAttempt: 0,
      ...over,
    };
  };
  const ev = (t: Ticket) => ({ ticketId: t.ticketId, timestamp: t.createdAt, actorRole: 'reporter' as const, actorPseudoId: 'reporter', fromState: 'none' as const, toState: 'received' as const, reasonCode: 'R' });

  it('lock items make simultaneous reports in one place create exactly one ticket', async () => {
    const cells = [geohash(RANCHI.lat, RANCHI.lng, 7), ...ngeohash.neighbors(geohash(RANCHI.lat, RANCHI.lng, 7))];
    const [a, b] = [ticket(), ticket()];
    const results = await Promise.all([repo.createTicketWithLocks(a, cells, 5000, ev(a)), repo.createTicketWithLocks(b, cells, 5000, ev(b))]);
    expect(results.map((r) => r.kind).sort()).toEqual(['created', 'locked']);
    // An expired lock no longer blocks.
    const c = ticket({ createdAt: ist(14) + 6000 });
    expect((await repo.createTicketWithLocks(c, cells, 5000, ev(c))).kind).toBe('created');
  });

  it('bed slot sharding: 70 concurrent holds on a 60-bed sharded shelter, exactly 60 win, all returned', async () => {
    const BIG = 'shelter-fake-big';
    const zone = [geohash(23.5829, 85.1935, ZONE_PRECISION)];
    const beds = async () => (await repo.listSupplyInZones(zone)).find((x) => x.itemId === BIG)!.available;
    expect(await beds()).toBe(60);
    // Some 3-person families too, so multi-shard takes happen as shards run low.
    const qty = (i: number) => (i % 7 === 0 ? 3 : 1);
    const ids = Array.from({ length: 70 }, (_, i) => `big-${i}`);
    const won = await Promise.all(ids.map((id, i) => repo.holdSupply(BIG, id, qty(i), 9e15)));
    const taken = ids.reduce((n, _, i) => n + (won[i] ? qty(i) : 0), 0);
    expect(taken).toBeLessThanOrEqual(60);
    expect(await beds()).toBe(60 - taken);
    expect(taken).toBeGreaterThanOrEqual(58); // only a leftover smaller than a family may stay free
    // Never below zero on any shard, and every release puts beds back where they came from.
    await Promise.all(ids.filter((_, i) => won[i]).map((id) => repo.releaseHold(id)));
    expect(await beds()).toBe(60);
  });

  it('food runs: byDonor lists only that donor, and dedupe never merges a report into a food run', async () => {
    const food = { packaging: 'BULK_VESSELS' as const, portions: 20, readyAt: ist(14), safeUntil: ist(17), pickupName: 'x', donorId: 'donor-a' };
    const mine = [ticket({ createdAt: ist(14) + 1, food, donorId: 'donor-a' }), ticket({ createdAt: ist(14) + 2, food, donorId: 'donor-a' })];
    const theirs = ticket({ createdAt: ist(14) + 3, food: { ...food, donorId: 'donor-b' }, donorId: 'donor-b' });
    for (const t of [...mine, theirs]) expect(await repo.createFoodRun(t, ev(t))).toBe(true);
    expect(await repo.createFoodRun(mine[0]!, ev(mine[0]!))).toBe(false); // never twice
    expect((await repo.listDonorListings('donor-a', 10)).map((t) => t.ticketId)).toEqual([mine[1]!.ticketId, mine[0]!.ticketId]);
    expect(await repo.findOpenTicketsInCells([mine[0]!.geohash7])).toEqual([]);

    // A booking: Food ready and the expiry timer race; exactly one wins.
    const booking = ticket({ createdAt: ist(14) + 4, status: 'booked', food, donorId: 'donor-a' });
    expect(await repo.createFoodRun(booking, ev(booking))).toBe(true);
    const at = ist(15);
    const ready = { ticketId: booking.ticketId, from: ['booked' as const], expectedVersion: 0, to: 'received' as const, event: { actorRole: 'donor' as const, actorPseudoId: 'p', reasonCode: 'FOOD_READY' }, nowMs: at };
    const expire = { ticketId: booking.ticketId, from: ['booked' as const], to: 'closed_by_coordinator' as const, set: { closeReason: 'BOOKING_EXPIRED', lat: 23.38, lng: 85.29, geohash7: 'tun2x0e' }, event: { actorRole: 'system' as const, actorPseudoId: 'system', reasonCode: 'BOOKING_EXPIRED' }, nowMs: at };
    const won = await Promise.all([repo.transition(ready), repo.transition(expire)]);
    expect(won.filter(Boolean)).toHaveLength(1);
    const after = (await repo.getTicket(booking.ticketId))!;
    expect(['received', 'closed_by_coordinator']).toContain(after.status);
    if (after.status === 'closed_by_coordinator') expect(after).toMatchObject({ lat: 23.38, lng: 85.29, geohash7: 'tun2x0e' }); // expiry keeps only the coarse spot
  });

  it('buddy pairing is one transaction, single use, and invites stay out of the volunteer list', async () => {
    const now = ist(14);
    expect(await repo.createBuddyInvite('vol-fake-asha', 'h1', now, now + 600_000)).toBe(true);
    expect(await repo.createBuddyInvite('vol-fake-ravi', 'h1', now, now + 600_000)).toBe(false); // hash in use
    // Two people race to use one code: exactly one pair forms.
    const r = await Promise.all([repo.pairVolunteers('h1', 'vol-fake-asha', 'vol-fake-ravi', now), repo.pairVolunteers('h1', 'vol-fake-asha', 'vol-fake-van', now)]);
    expect(r.filter(Boolean)).toHaveLength(1);
    expect((await repo.getVolunteer('vol-fake-asha'))!.buddyId).toBeDefined();
    expect((await repo.listVolunteers()).some((v) => v.volunteerId.startsWith('INVITE#'))).toBe(false);
    const partner = (await repo.getVolunteer('vol-fake-asha'))!.buddyId!;
    expect(await repo.unpairVolunteers('vol-fake-asha', partner)).toBe(true);
    expect(await repo.unpairVolunteers('vol-fake-asha', partner)).toBe(false);
  });

  it('WhatsApp: chat sessions are version-guarded, expire, and byPhone finds only that donor', async () => {
    const now = ist(14);
    const chat = { senderHash: 'h-chat', version: 0, role: 'citizen' as const, greeted: true, windowStart: now, msgCount: 1, seen: ['m1'], draftId: randomUUID(), photo: false, updatedAt: now };
    expect(await repo.putChat(chat, undefined)).toBe(true);
    expect(await repo.putChat(chat, undefined)).toBe(false); // two first messages race: one wins
    const stored = (await repo.getChat('h-chat'))!;
    expect(stored).toMatchObject({ version: 1, seen: ['m1'] });
    expect(stored).not.toHaveProperty('ttl');
    expect(await repo.putChat({ ...stored, msgCount: 2 }, 1)).toBe(true);
    expect(await repo.putChat({ ...stored, msgCount: 3 }, 1)).toBe(false); // stale version loses
    expect(await repo.findOpenTicketsInCells(['tuhsv9x'])).toEqual([]); // CHAT# items never look like tickets

    await repo.registerVolunteer({ volunteerId: 'donor-wa', displayName: '[FAKE] Mess', approved: true, verified: false, kind: 'donor' });
    expect(await repo.setDonorPhone('donor-wa', 'ph-1')).toBe(true);
    expect(await repo.setDonorPhone('donor-wa', 'ph-1')).toBe(true); // same number again is fine
    expect(await repo.setDonorPhone('donor-wa', 'ph-2')).toBe(false); // set once
    expect(await repo.setDonorPhone('vol-fake-asha', 'ph-3')).toBe(false); // volunteers never get one
    expect((await repo.findDonorsByPhoneHash('ph-1')).map((v) => v.volunteerId)).toEqual(['donor-wa']);
    expect(await repo.findDonorsByPhoneHash('ph-2')).toEqual([]);
  });

  it('approval works on real DynamoDB, and donors and volunteers never turn into each other', async () => {
    await repo.registerVolunteer({ volunteerId: 'appr-vol', displayName: '[FAKE] Vol', approved: false, verified: false, kind: 'volunteer' });
    await repo.registerVolunteer({ volunteerId: 'appr-donor', displayName: '[FAKE] Mess', approved: false, verified: false, kind: 'donor' });
    expect(await repo.setVolunteerApproval('appr-vol', true, true, 'volunteer', 'BIKE')).toBe(true);
    expect(await repo.getVolunteer('appr-vol')).toMatchObject({ approved: true, verified: true, vehicleType: 'BIKE' });
    expect(await repo.setVolunteerApproval('appr-donor', true, false, 'donor', 'NONE')).toBe(true);
    expect(await repo.setVolunteerApproval('appr-donor', true, false, 'volunteer', 'NONE')).toBe(false);
    expect(await repo.setVolunteerApproval('appr-vol', true, false, 'donor', 'NONE')).toBe(false);
    expect(await repo.setVolunteerApproval('nobody', true, false, 'volunteer', 'NONE')).toBe(false);
  });

  it('byArea finds free, on-shift volunteers by zone (verified only when asked)', async () => {
    const zone = geohash(23.3441, 85.3096, 4);
    const free = await repo.listAvailableVolunteersInZones([zone], { verifiedOnly: false, seenSince: 0 });
    expect(free.map((v) => v.volunteerId)).toContain('vol-fake-asha');
    expect(free.map((v) => v.volunteerId)).not.toContain('vol-fake-new'); // unapproved, no area
    expect(await repo.listAvailableVolunteersInZones([zone], { verifiedOnly: false, seenSince: Date.now() + 86_400_000 })).toEqual([]); // off shift
  });

  it('the last bed goes to exactly one ticket under a real race', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => repo.holdSupply('shelter-fake-03', `t${i}`, 2, 9e15)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const items = await repo.listSupplyInZones([geohash(23.3809, 85.3340, ZONE_PRECISION)]);
    expect(items.find((s) => s.itemId === 'shelter-fake-03')!.available).toBe(0);
    // Release returns the beds exactly once.
    const winner = `t${results.indexOf(true)}`;
    expect(await repo.releaseHold(winner)).toBe(true);
    expect(await repo.releaseHold(winner)).toBe(false);
    expect((await repo.listSupplyInZones([geohash(23.3809, 85.3340, ZONE_PRECISION)])).find((s) => s.itemId === 'shelter-fake-03')!.available).toBe(2);
  });

  it('transitions are conditional on status and version, claim volunteers atomically, and append an event', async () => {
    const t = ticket({ status: 'matching' });
    await repo.createTicketWithLocks(t, [], 0, ev(t));
    const args = { ticketId: t.ticketId, from: ['matching' as const], expectedVersion: 0, to: 'assigned' as const, claimVolunteers: ['vol-fake-asha'], event: { actorRole: 'volunteer' as const, actorPseudoId: 'x', reasonCode: 'ACCEPT' }, nowMs: ist(14) };
    const [first, second] = await Promise.all([repo.transition(args), repo.transition(args)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect((await repo.getVolunteer('vol-fake-asha'))!.activeTicketId).toBe(t.ticketId);
    expect((await repo.listEvents(t.ticketId)).map((e) => e.reasonCode)).toEqual(['R', 'ACCEPT']);

    // Several changes in the same millisecond, each without a version check, still list in order.
    for (const [from, to] of [['assigned', 'en_route'], ['en_route', 'awaiting_handoff']] as const) {
      expect(await repo.transition({ ticketId: t.ticketId, from: [from], to, event: { actorRole: 'volunteer', actorPseudoId: 'x', reasonCode: to }, nowMs: ist(14) })).toBeDefined();
    }
    expect((await repo.listEvents(t.ticketId)).map((e) => e.reasonCode)).toEqual(['R', 'ACCEPT', 'en_route', 'awaiting_handoff']);

    // A volunteer already on a run cannot be claimed for another ticket; the whole transaction fails.
    const u = ticket({ status: 'matching' });
    await repo.createTicketWithLocks(u, [], 0, ev(u));
    expect(await repo.transition({ ...args, ticketId: u.ticketId })).toBeUndefined();
    expect((await repo.getTicket(u.ticketId))!.status).toBe('matching');
  });

  it('releases volunteers in the same commit as the ticket change, and never clears another ticket\'s claim', async () => {
    const t = ticket({ status: 'matching' });
    const u = ticket({ status: 'matching' });
    for (const x of [t, u]) await repo.createTicketWithLocks(x, [], 0, ev(x));
    await repo.registerVolunteer({ volunteerId: 'rel-a', displayName: '[FAKE] A', approved: true, verified: false, kind: 'volunteer' });
    await repo.registerVolunteer({ volunteerId: 'rel-b', displayName: '[FAKE] B', approved: true, verified: false, kind: 'volunteer' });
    const go = (id: string, from: TicketState, to: TicketState, more: Record<string, unknown>) =>
      repo.transition({ ticketId: id, from: [from], to, event: { actorRole: 'system', actorPseudoId: 'system', reasonCode: to }, nowMs: ist(14), ...more });
    expect(await go(t.ticketId, 'matching', 'assigned', { claimVolunteers: ['rel-a'] })).toBeDefined();
    expect(await go(u.ticketId, 'matching', 'assigned', { claimVolunteers: ['rel-b'] })).toBeDefined();

    // A ticket change that fails releases nobody.
    expect(await go(t.ticketId, 'matching', 'closed_by_coordinator', { releaseVolunteers: ['rel-a'] })).toBeUndefined();
    expect((await repo.getVolunteer('rel-a'))!.activeTicketId).toBe(t.ticketId);

    // Close t, naming both: only t's holder is freed; rel-b keeps u (ownership).
    expect(await go(t.ticketId, 'assigned', 'closed_by_coordinator', { releaseVolunteers: ['rel-a', 'rel-b', 'rel-missing'] })).toBeDefined();
    expect((await repo.getVolunteer('rel-a'))!.activeTicketId).toBeUndefined();
    expect((await repo.getVolunteer('rel-b'))!.activeTicketId).toBe(u.ticketId);
    // rel-a is free for a new run at once.
    const w = ticket({ status: 'matching' });
    await repo.createTicketWithLocks(w, [], 0, ev(w));
    expect(await go(w.ticketId, 'matching', 'assigned', { claimVolunteers: ['rel-a'] })).toBeDefined();
  });

  it('the sparse open-tickets index: geo queries find open tickets, and a closed ticket drops out', async () => {
    const t = ticket({ status: 'matching' });
    await repo.createTicketWithLocks(t, [], 0, ev(t));
    const cell5 = geohash(RANCHI.lat, RANCHI.lng, 5);
    expect((await repo.listOpenInCells([cell5], ['matching'])).map((x) => x.ticketId)).toEqual([t.ticketId]);
    expect((await repo.findOpenTicketsInCells([t.geohash7])).map((x) => x.ticketId)).toEqual([t.ticketId]);
    expect(await repo.listOpenInCells([geohash(19.076, 72.8777, 5)])).toEqual([]);

    await repo.transition({ ticketId: t.ticketId, from: ['matching'], to: 'declined', event: { actorRole: 'volunteer', actorPseudoId: 'x', reasonCode: 'DECLINED' }, nowMs: ist(15) });
    expect((await repo.getTicket(t.ticketId))!.openZone).toBeUndefined();
    expect(await repo.listOpenInCells([cell5])).toEqual([]);
  });

  it('pages through more than 1 MB: nothing is lost past the first page', async () => {
    const zone = geohash(RANCHI.lat, RANCHI.lng, ZONE_PRECISION);
    const pad = 'x'.repeat(1500);
    const ids: string[] = [];
    for (let b = 0; b < 32; b++) {
      const items = Array.from({ length: 25 }, () => {
        const t = ticket({ status: 'matching' });
        ids.push(t.ticketId);
        return { PutRequest: { Item: { pk: t.ticketId, ...t, openZone: zone, notes: pad } } };
      });
      await doc.send(new BatchWriteCommand({ RequestItems: { [tables.tickets]: items } }));
    }
    let queries = 0;
    const counter = 'count-queries';
    client.middlewareStack.add(
      (next, ctx) => async (args) => {
        if (ctx.commandName === 'QueryCommand') queries++;
        return next(args);
      },
      { step: 'initialize', name: counter },
    );
    const found = await repo.listOpenInCells([zone], ['matching']);
    client.middlewareStack.remove(counter);
    expect(found).toHaveLength(ids.length); // 800 items x ~2 KB is well over one 1 MB page
    expect(queries).toBeGreaterThan(1); // DynamoDB really split it, and every page was read
    // A filter that matches nothing still reads every page and returns empty, not a partial answer.
    expect(await repo.listOpenInCells([zone], ['stale'])).toEqual([]);
  }, 60_000);

  it('listByStatus is newest first and filters to one shelter on the server', async () => {
    for (const [i, item] of ['shelter-fake-01', 'shelter-fake-02', 'shelter-fake-01'].entries()) {
      const t = ticket({ status: 'assigned', createdAt: ist(14) + i, supplyHold: { itemId: item, type: 'shelter_bed', name: 'x', quantity: 1, lat: 0, lng: 0, needsReconfirm: false } });
      await repo.createTicketWithLocks(t, [], 0, ev(t));
    }
    const mine = await repo.listByStatus(['assigned'], { holdItemId: 'shelter-fake-01' });
    expect(mine).toHaveLength(2);
    expect(mine[0]!.createdAt).toBeGreaterThan(mine[1]!.createdAt);
  });

  it('runs the whole loop with DynamoDB behind the use cases', async () => {
    const clock = new ManualClock(ist(14));
    const deps: MemoryDeps = makeMemoryDeps({ clock, seed: false });
    (deps as unknown as { repo: Repo }).repo = repo;
    const call = (method: string, path: string, body: Record<string, unknown> = {}, principal?: Principal) => route(deps, { method, path, body, principal, headers: {} });

    const reportId = randomUUID();
    const statusToken = randomBytes(32).toString('base64url');
    await call('POST', '/reports/upload', { reportId });
    await deps.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
    expect((await call('POST', '/reports', { reportId, statusToken, ...RANCHI, capturedAt: clock.now() })).status).toBe(200);
    await deps.workflow.lastRun;
    const status = async () => ((await route(deps, { method: 'GET', path: `/reports/${reportId}/status`, body: {}, headers: { 'x-status-token': statusToken } })).body as { state: string }).state;

    expect(await status()).toBe('Received');
    expect((await call('POST', `/volunteer/tickets/${reportId}/accept`, {}, vol('vol-fake-asha'))).body).toMatchObject({ status: 'assigned' });
    expect(await status()).toBe('Assigned');
    expect((await call('POST', `/volunteer/tickets/${reportId}/close`, { outcome: 'declined' }, vol('vol-fake-asha'))).body).toEqual({ status: 'declined' });
    expect(await status()).toBe('Resolved');

    const t = (await repo.getTicket(reportId))!;
    expect(t.openZone).toBeUndefined();
    expect(t.taskToken).toBeUndefined();
    expect((await repo.getVolunteer('vol-fake-asha'))!.activeTicketId).toBeUndefined();
    expect((await repo.listEvents(reportId)).map((e) => e.toState)).toEqual(expect.arrayContaining(['received', 'assigned', 'declined']));
  }, 60_000);

  it('team position: only a team member on a run, at most every minGap, never bumps the version', async () => {
    const t = ticket({ status: 'en_route', team: ['vol-a', 'vol-b'] });
    await repo.createTicketWithLocks(t, [], 0, ev(t));
    expect(await repo.setTeamPosition(t.ticketId, 'vol-a', 23.35, 85.31, ist(14), 10_000)).toBe(true);
    expect(await repo.setTeamPosition(t.ticketId, 'vol-b', 23.36, 85.31, ist(14) + 5_000, 10_000)).toBe(false); // too soon
    expect(await repo.setTeamPosition(t.ticketId, 'vol-b', 23.36, 85.31, ist(14) + 10_000, 10_000)).toBe(true);
    expect(await repo.setTeamPosition(t.ticketId, 'vol-x', 23.36, 85.31, ist(15), 10_000)).toBe(false); // not on the team
    const got = (await repo.getTicket(t.ticketId))!;
    expect(got.teamPosition).toEqual({ lat: 23.36, lng: 85.31, at: ist(14) + 10_000, by: 'vol-b' });
    expect(got.version).toBe(t.version);
    const done = ticket({ status: 'helped', team: ['vol-a'] });
    await repo.createTicketWithLocks(done, [], 0, ev(done));
    expect(await repo.setTeamPosition(done.ticketId, 'vol-a', 23.35, 85.31, ist(14), 10_000)).toBe(false); // not on a run
  });

  it('stock counts: set free beds across shards in one transaction; never on a hold row or a missing item', async () => {
    const BIG = 'shelter-fake-big';
    expect(await repo.setSupplyStock(BIG, 23, true, ist(15))).toBe(true);
    expect(await repo.getSupply(BIG)).toMatchObject({ available: 23, active: true, lastConfirmed: ist(15) });
    expect(await repo.setSupplyStock('shelter-fake-03', 5, false, ist(15))).toBe(true);
    expect(await repo.getSupply('shelter-fake-03')).toMatchObject({ available: 5, active: false });
    expect(await repo.holdSupply('shelter-fake-02', 'stock-hold', 1, 9e15)).toBe(true);
    expect(await repo.setSupplyStock('HOLD#stock-hold', 4, true, ist(15))).toBe(false); // not a supply item
    expect(await repo.getSupply('HOLD#stock-hold')).toBeUndefined();
    expect(await repo.setSupplyStock('no-such-item', 4, true, ist(15))).toBe(false);
    // Put the seed back for any later test.
    await repo.releaseHold('stock-hold');
    expect(await repo.setSupplyStock(BIG, 60, true, ist(14))).toBe(true);
    expect(await repo.setSupplyStock('shelter-fake-03', 2, true, ist(14))).toBe(true);
  });
});

describe.runIf(!available)('DynamoDB Local not running', () => {
  it.skip(`start it with "npm run ddb:local" to run the DynamoDB integration tests (${ENDPOINT})`, () => {});
});
