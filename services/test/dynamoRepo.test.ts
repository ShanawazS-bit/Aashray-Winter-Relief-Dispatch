import { ConditionalCheckFailedException, DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { collectPages, DynamoRepo, MAX_PAGES } from '../src/adapters/aws/dynamoRepo.js';

const ddb = mockClient(DynamoDBDocumentClient);
const tables = { tickets: 'Tickets', supply: 'Supply', volunteers: 'Volunteers', events: 'Events' };
let repo: DynamoRepo;

const condFail = () => new ConditionalCheckFailedException({ message: 'cond', $metadata: {} });
const cancelled = () => new TransactionCanceledException({ message: 'cancelled', $metadata: {} });

beforeEach(() => {
  ddb.reset();
  // Unsharded by default; a test that needs other reads overrides this.
  ddb.on(GetCommand).resolves({});
  repo = new DynamoRepo(tables, new DynamoDBClient({ region: 'ap-south-1' }));
});

describe('DynamoRepo conditional writes', () => {
  it('holds supply with a conditional decrement and a conditional hold put in one transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await repo.holdSupply('shelter-1', 't1', 2, 99)).toBe(true);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items[0]!.Update).toMatchObject({ UpdateExpression: 'SET available = available - :q', ConditionExpression: 'available >= :q' });
    expect(items[1]!.Put).toMatchObject({ ConditionExpression: 'attribute_not_exists(pk)', Item: { pk: 'HOLD#t1' } });
  });

  it('reports a failed hold when the condition fails (no read-check-write)', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled());
    expect(await repo.holdSupply('shelter-1', 't1', 1, 99)).toBe(false);
    // The only read is the shard count (configuration), never the stock it is about to change.
    expect(ddb.commandCalls(GetCommand).map((c) => c.args[0].input.ProjectionExpression)).toEqual(['shards']);
  });

  it('transition conditions on status and version, claims volunteers, and writes the event atomically', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'assigned' } });
    await repo.transition({
      ticketId: 't1',
      from: ['matching'],
      expectedVersion: 4,
      to: 'assigned',
      set: { team: ['v1'] },
      remove: ['taskToken'],
      claimVolunteers: ['v1'],
      event: { actorRole: 'volunteer', actorPseudoId: 'abc', reasonCode: 'ACCEPT' },
      nowMs: 1,
    });
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(3);
    expect(items[0]!.Update!.ConditionExpression).toBe('#st = :from AND version = :ver');
    expect(items[0]!.Update!.ExpressionAttributeValues).toMatchObject({ ':from': 'matching', ':ver': 4 });
    expect(items[0]!.Update!.UpdateExpression).toContain('REMOVE');
    expect(items[1]!.Update!.ConditionExpression).toContain('attribute_not_exists(activeTicketId)');
    expect(items[2]!.Put).toMatchObject({ TableName: 'Events', Item: { fromState: 'matching', toState: 'assigned', reasonCode: 'ACCEPT' } });
    // Events rows hold only the fixed schema fields (plus the sort key).
    expect(Object.keys(items[2]!.Put!.Item!).sort()).toEqual(
      ['actorPseudoId', 'actorRole', 'fromState', 'reasonCode', 'sk', 'ticketId', 'timestamp', 'toState'].sort(),
    );
    // Ordered by the version the change produced, and never overwrites an existing event.
    expect(items[2]!.Put!.Item!.sk).toBe('v0000000005');
    expect(items[2]!.Put!.ConditionExpression).toBe('attribute_not_exists(sk)');
  });

  it('without a version check, a transition reads the current version to order its event', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'assigned', version: 7 } });
    await repo.transition({ ticketId: 't1', from: ['assigned'], to: 'en_route', event: { actorRole: 'volunteer', actorPseudoId: 'x', reasonCode: 'GO' }, nowMs: 1 });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
    expect(ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![1]!.Put!.Item!.sk).toBe('v0000000008');
  });

  it('a transition for a ticket in another state is refused without writing', async () => {
    ddb.on(GetCommand).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'helped', version: 7 } });
    expect(await repo.transition({ ticketId: 't1', from: ['assigned'], to: 'en_route', event: { actorRole: 'volunteer', actorPseudoId: 'x', reasonCode: 'GO' }, nowMs: 1 })).toBeUndefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('returns undefined when the transition loses a race', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled());
    ddb.on(GetCommand).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'matching', version: 2 } });
    const r = await repo.transition({
      ticketId: 't1',
      from: ['matching'],
      to: 'assigned',
      event: { actorRole: 'system', actorPseudoId: 'system', reasonCode: 'X' },
      nowMs: 1,
    });
    expect(r).toBeUndefined();
  });

  it('creates tickets under lock items that check their own expiry', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const cells = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    await repo.createTicketWithLocks(
      { ticketId: 't1', createdAt: 1000 } as never,
      cells,
      5000,
      { ticketId: 't1', timestamp: 1000, actorRole: 'reporter', actorPseudoId: 'reporter', fromState: 'none', toState: 'received', reasonCode: 'R' },
    );
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(11);
    expect(items[0]!.Put).toMatchObject({ Item: { pk: 'LOCK#a', expiresAt: 6000 }, ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now' });
    expect(items[9]!.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
  });

  it('updateIfVersion is conditional on version', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { pk: 't1', version: 3 } });
    await repo.updateIfVersion('t1', 2, { taskToken: 'tok' }, 1);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ConditionExpression).toBe('version = :ver');
  });
});

describe('DynamoRepo reads and remaining writes', () => {
  it('getReport reads strongly and strips the partition key', async () => {
    ddb.on(GetCommand).resolves({ Item: { pk: 'REPORT#r1', reportId: 'r1', ticketId: 't1' } });
    expect(await repo.getReport('r1')).toEqual({ reportId: 'r1', ticketId: 't1' });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input).toMatchObject({ Key: { pk: 'REPORT#r1' }, ConsistentRead: true });
    ddb.on(GetCommand).resolves({});
    expect(await repo.getReport('nope')).toBeUndefined();
  });

  it('putReportIfAbsent is false on a duplicate and rethrows other errors', async () => {
    ddb.on(PutCommand).resolvesOnce({}).rejectsOnce(condFail()).rejectsOnce(new Error('throttled'));
    const r = { reportId: 'r1', ticketId: 't1', statusTokenHash: 'h', createdAt: 1 };
    expect(await repo.putReportIfAbsent(r)).toBe(true);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(await repo.putReportIfAbsent(r)).toBe(false);
    await expect(repo.putReportIfAbsent(r)).rejects.toThrow('throttled');
  });

  it('dedupe: reads the sparse open-tickets index by exact cell, and re-reads candidates strongly', async () => {
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':c': 'ttnfv2u' } }).resolves({ Items: [{ pk: 't1', ticketId: 't1', status: 'matching' }] });
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':c': 'ttnfv2v' } }).resolves({
      Items: [{ pk: 't1', ticketId: 't1', status: 'matching' }, { pk: 't3', ticketId: 't3', status: 'stale' }, { pk: 't4', ticketId: 't4', status: 'assigned' }],
    });
    ddb.on(GetCommand, { Key: { pk: 't1' } }).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'matching' } });
    ddb.on(GetCommand, { Key: { pk: 't3' } }).resolves({ Item: { pk: 't3', ticketId: 't3', status: 'stale' } });
    // The index said assigned, but the strong read shows it closed in the meantime.
    ddb.on(GetCommand, { Key: { pk: 't4' } }).resolves({ Item: { pk: 't4', ticketId: 't4', status: 'declined' } });
    const found = await repo.findOpenTicketsInCells(['ttnfv2u', 'ttnfv2v']);
    expect(found.map((t) => t.ticketId).sort()).toEqual(['t1', 't3']);
    const q = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(q).toHaveLength(2);
    expect(q[0]).toMatchObject({ IndexName: 'byOpenZone', KeyConditionExpression: 'openZone = :z AND geohash7 = :c', ExpressionAttributeValues: { ':z': 'ttnf' } });
    expect(q[0]!.FilterExpression).toMatch(/^#st IN \(/);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(3); // t1 read once despite two cells
    expect(ddb.commandCalls(GetCommand).every((c) => c.args[0].input.ConsistentRead)).toBe(true);
    expect(ddb.commandCalls(ScanCommand)).toHaveLength(0);
  });

  it('listOpenInCells uses begins_with on the sort key for cells finer than a zone, and only the partition for a zone', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    await repo.listOpenInCells(['ttnfv', 'ttnf', 'ttnfv']);
    const q = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(q).toHaveLength(2); // duplicate cells are read once
    expect(q[0]).toMatchObject({ KeyConditionExpression: 'openZone = :z AND begins_with(geohash7, :c)', ExpressionAttributeValues: { ':z': 'ttnf', ':c': 'ttnfv' } });
    expect(q[1]).toMatchObject({ KeyConditionExpression: 'openZone = :z', ExpressionAttributeValues: { ':z': 'ttnf' } });
    expect(q[1]!.FilterExpression).toBeUndefined();
  });

  it('createTicketWithLocks reports locked when another report holds a cell', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled());
    const ev = { ticketId: 't1', timestamp: 1, actorRole: 'reporter', actorPseudoId: 'reporter', fromState: 'none', toState: 'received', reasonCode: 'R' } as const;
    expect(await repo.createTicketWithLocks({ ticketId: 't1', createdAt: 1 } as never, ['a'], 5000, ev)).toEqual({ kind: 'locked' });
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    await expect(repo.createTicketWithLocks({ ticketId: 't1', createdAt: 1 } as never, ['a'], 5000, ev)).rejects.toThrow('boom');
  });

  it('confirmDuplicate only merges into open tickets and never moves freshness backwards', async () => {
    ddb.on(UpdateCommand).resolvesOnce({}).rejectsOnce(condFail());
    expect(await repo.confirmDuplicate('t1', 500, 600, true)).toBe(true);
    const [merge, fresh] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    expect(merge!.ConditionExpression).toMatch(/^#st IN \(/);
    expect(Object.values(merge!.ExpressionAttributeValues!)).not.toContain('helped');
    expect(Object.values(merge!.ExpressionAttributeValues!)).toContain('stale');
    expect(merge!.UpdateExpression).toContain('safeguarding = :t');
    expect(fresh!.ConditionExpression).toBe('lastConfirmedAt < :c');
  });

  it('confirmDuplicate without a child flag leaves safeguarding alone, and is false for a closed ticket', async () => {
    ddb.on(UpdateCommand).resolves({});
    await repo.confirmDuplicate('t1', 500, 600, false);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).not.toContain('safeguarding');
    ddb.reset();
    ddb.on(UpdateCommand).rejects(condFail());
    expect(await repo.confirmDuplicate('t1', 500, 600, false)).toBe(false);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
  });

  it('listByStatus reads newest first per status, caps the result, and can filter to one shelter', async () => {
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':s': 'escalated' } }).resolves({ Items: [{ pk: 'a', ticketId: 'a', createdAt: 1 }, { pk: 'b', ticketId: 'b', createdAt: 3 }] });
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':s': 'stale' } }).resolves({ Items: [{ pk: 'c', ticketId: 'c', createdAt: 2 }] });
    const r = await repo.listByStatus(['escalated', 'stale'], { limit: 2 });
    expect(r.map((t) => t.ticketId)).toEqual(['b', 'c']);
    expect(r[0]).not.toHaveProperty('pk');
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q).toMatchObject({ IndexName: 'byStatus', ScanIndexForward: false, ExpressionAttributeNames: { '#st': 'status' } });
    expect(q.FilterExpression).toBeUndefined();
    ddb.reset();
    ddb.on(QueryCommand).resolves({ Items: [] });
    await repo.listByStatus(['assigned'], { holdItemId: 'shelter-1' });
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({ FilterExpression: 'supplyHold.itemId = :h', ExpressionAttributeValues: { ':h': 'shelter-1' } });
  });

  it('listSupplyInZones queries the zone index (hold items have no zone), with the dispatchable filter only when asked', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ pk: 'shelter-1', itemId: 'shelter-1', zone: 'ttnf' }] });
    expect(await repo.listSupplyInZones(['ttnf', 'ttnf'])).toEqual([{ itemId: 'shelter-1', zone: 'ttnf' }]);
    const plain = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ TableName: 'Supply', IndexName: 'byZone', KeyConditionExpression: '#z = :z', ExpressionAttributeNames: { '#z': 'zone' } });
    expect(plain[0]!.FilterExpression).toBeUndefined();
    ddb.resetHistory();
    await repo.listSupplyInZones(['ttnf'], { dispatchableAt: 500 });
    const f = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(f.FilterExpression).toContain('available > :zero');
    expect(f.FilterExpression).toContain('safeUntil > :now');
    expect(f.ExpressionAttributeValues).toMatchObject({ ':now': 500, ':t': true });
    expect(ddb.commandCalls(ScanCommand)).toHaveLength(0);
  });

  it('available volunteers come from the byArea index per zone, filtered on the server (no scan)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ volunteerId: 'v1' }] });
    await repo.listAvailableVolunteersInZones(['ttng', 'ttng', 'ttnf'], { verifiedOnly: true, seenSince: 100 });
    await repo.listAvailableVolunteersInZones(['ttng'], { verifiedOnly: false, seenSince: 100 });
    const calls = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(calls).toHaveLength(3); // duplicate zones are read once
    expect(calls[0]).toMatchObject({ IndexName: 'byArea', KeyConditionExpression: 'areaZone = :z', ExpressionAttributeValues: { ':z': 'ttng', ':since': 100 } });
    expect(calls[0]!.FilterExpression).toBe('approved = :t AND attribute_not_exists(activeTicketId) AND areaSeenAt >= :since AND verified = :t');
    expect(calls[2]!.FilterExpression).toBe('approved = :t AND attribute_not_exists(activeTicketId) AND areaSeenAt >= :since');
    expect(ddb.commandCalls(ScanCommand)).toHaveLength(0);
  });

  it('records a volunteer area only for a volunteer that exists', async () => {
    ddb.on(UpdateCommand).resolves({});
    await repo.setVolunteerArea('v1', 'ttnfv', 'ttnf', 5);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
      Key: { volunteerId: 'v1' },
      ConditionExpression: 'attribute_exists(volunteerId)',
      ExpressionAttributeValues: { ':c': 'ttnfv', ':z': 'ttnf', ':at': 5 },
    });
  });

  it('a terminal transition removes the ticket from the open-tickets index', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(GetCommand).resolves({ Item: { pk: 't1', ticketId: 't1', status: 'helped' } });
    const ev = { actorRole: 'volunteer' as const, actorPseudoId: 'x', reasonCode: 'HELPED' };
    await repo.transition({ ticketId: 't1', from: ['awaiting_handoff'], to: 'helped', expectedVersion: 3, event: ev, nowMs: 1 });
    await repo.transition({ ticketId: 't1', from: ['matching'], to: 'assigned', expectedVersion: 1, event: ev, nowMs: 1 });
    const [closing, open] = ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems![0]!.Update!);
    expect(Object.values(closing!.ExpressionAttributeNames!)).toContain('openZone');
    expect(closing!.UpdateExpression).toMatch(/REMOVE/);
    expect(Object.values(open!.ExpressionAttributeNames!)).not.toContain('openZone');
  });

  it('releaseHold returns the held quantity and deletes the hold in one transaction', async () => {
    ddb.on(GetCommand).resolves({ Item: { itemId: 'shelter-1', quantity: 3, expiresAt: 9 } });
    ddb.on(TransactWriteCommand).resolves({});
    expect(await repo.releaseHold('t1')).toBe(true);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items[0]!.Delete).toMatchObject({ Key: { pk: 'HOLD#t1' }, ConditionExpression: 'attribute_exists(pk)' });
    expect(items[1]!.Update).toMatchObject({ Key: { pk: 'shelter-1' }, ExpressionAttributeValues: { ':q': 3 } });
  });

  it('releaseHold is a no-op without a hold, and false when someone else released it first', async () => {
    ddb.on(GetCommand).resolves({});
    expect(await repo.releaseHold('t1')).toBe(false);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    ddb.on(GetCommand).resolves({ Item: { itemId: 'shelter-1', quantity: 1, expiresAt: 9 } });
    ddb.on(TransactWriteCommand).rejects(cancelled());
    expect(await repo.releaseHold('t1')).toBe(false);
  });

  it('consumeHold and extendHold are conditional on the hold existing', async () => {
    ddb.on(DeleteCommand).resolvesOnce({}).rejectsOnce(condFail());
    expect(await repo.consumeHold('t1')).toBe(true);
    expect(await repo.consumeHold('t1')).toBe(false);
    ddb.on(UpdateCommand).resolvesOnce({}).rejectsOnce(condFail());
    expect(await repo.extendHold('t1', 99)).toBe(true);
    expect(await repo.extendHold('t1', 99)).toBe(false);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({ ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeValues: { ':e': 99 } });
  });

  it('listExpiredHolds filters hold items by expiry', async () => {
    ddb.on(ScanCommand).resolves({ Items: [{ pk: 'HOLD#t1', ticketId: 't1', itemId: 's1', quantity: 1, expiresAt: 5 }] });
    expect(await repo.listExpiredHolds(10)).toEqual([{ ticketId: 't1', itemId: 's1' }]);
    expect(ddb.commandCalls(ScanCommand)[0]!.args[0].input.ExpressionAttributeValues).toEqual({ ':h': 'HOLD#', ':n': 10 });
  });

  it('registerVolunteer never overwrites an existing record (approval cannot be reset by re-registering)', async () => {
    const stored = { volunteerId: 'v1', displayName: 'Asha', approved: true, verified: true, kind: 'volunteer' as const };
    ddb.on(PutCommand).rejects(condFail());
    ddb.on(GetCommand).resolves({ Item: stored });
    expect(await repo.registerVolunteer({ ...stored, approved: false, verified: false })).toEqual(stored);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.ConditionExpression).toBe('attribute_not_exists(volunteerId)');
  });

  it('setVolunteerApproval is false for an unknown volunteer', async () => {
    ddb.on(UpdateCommand).rejects(condFail());
    expect(await repo.setVolunteerApproval('ghost', true, false, 'volunteer', 'NONE')).toBe(false);
  });

  it('listVolunteers and listEvents return plain records without sort keys', async () => {
    ddb.on(ScanCommand).resolves({ Items: [{ volunteerId: 'v1' }] });
    expect(await repo.listVolunteers()).toEqual([{ volunteerId: 'v1' }]);
    ddb.on(QueryCommand).resolves({ Items: [{ ticketId: 't1', sk: '1#ab', reasonCode: 'X' }] });
    expect(await repo.listEvents('t1')).toEqual([{ ticketId: 't1', reasonCode: 'X' }]);
  });

  it('holdSupply rethrows errors that are not condition failures', async () => {
    ddb.on(TransactWriteCommand).rejects(new Error('throttled'));
    await expect(repo.holdSupply('s1', 't1', 1, 9)).rejects.toThrow('throttled');
  });
});

describe('paging (LastEvaluatedKey is always followed)', () => {
  const page = (ids: string[], next?: string) => ({ Items: ids.map((id) => ({ pk: id, ticketId: id, createdAt: 0 })), ...(next && { LastEvaluatedKey: { pk: next } }) });

  it('keeps reading when a filtered page comes back empty but has a LastEvaluatedKey', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce(page([], 'k1')) // Limit applied before FilterExpression: empty page, more to read
      .resolvesOnce(page(['a'], 'k2'))
      .resolvesOnce(page(['b']));
    const r = await repo.listOpenInCells(['ttnf'], ['matching']);
    expect(r.map((t) => t.ticketId)).toEqual(['a', 'b']);
    const starts = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input.ExclusiveStartKey);
    expect(starts).toEqual([undefined, { pk: 'k1' }, { pk: 'k2' }]);
  });

  it('stops as soon as the target count is collected', async () => {
    ddb.on(QueryCommand).resolvesOnce(page(['a', 'b'], 'k1')).resolvesOnce(page(['c', 'd'], 'k2')).resolves(page(['never']));
    const r = await repo.listByStatus(['escalated'], { limit: 3 });
    expect(r).toHaveLength(3);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(2);
  });

  it('pages scans too (volunteers, expired holds) and event queries', async () => {
    ddb.on(ScanCommand).resolvesOnce({ Items: [{ volunteerId: 'v1' }], LastEvaluatedKey: { volunteerId: 'v1' } }).resolvesOnce({ Items: [{ volunteerId: 'v2' }] });
    expect((await repo.listVolunteers()).map((v) => v.volunteerId)).toEqual(['v1', 'v2']);
    ddb.on(QueryCommand).resolvesOnce({ Items: [{ ticketId: 't', sk: '1', reasonCode: 'A' }], LastEvaluatedKey: { sk: '1' } }).resolvesOnce({ Items: [{ ticketId: 't', sk: '2', reasonCode: 'B' }] });
    expect((await repo.listEvents('t')).map((e) => e.reasonCode)).toEqual(['A', 'B']);
  });

  it('gives up after MAX_PAGES so one request cannot loop forever', async () => {
    let n = 0;
    const r = await collectPages(async () => ({ Items: [{ n: n++ }], LastEvaluatedKey: { k: n } }));
    expect(r).toHaveLength(MAX_PAGES);
  });
});
