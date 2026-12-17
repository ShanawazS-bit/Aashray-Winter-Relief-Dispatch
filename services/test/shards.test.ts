import { DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { DynamoRepo } from '../src/adapters/aws/dynamoRepo.js';
import { planAcrossShards, shardCountFor, shardKey, splitIntoShards } from '../src/lib/shards.js';
import { seedSupply, seedSupplyRows } from '../src/seed.js';

describe('shard helpers', () => {
  it('splits evenly and shards only large shelters', () => {
    expect(splitIntoShards(23, 3)).toEqual([8, 8, 7]);
    expect(splitIntoShards(60, 6).reduce((a, b) => a + b)).toBe(60);
    expect(shardCountFor(6)).toBe(0);
    expect(shardCountFor(60)).toBe(6);
    expect(() => splitIntoShards(5, 0)).toThrow();
  });

  it('plans across shards from a start, or not at all', () => {
    expect(planAcrossShards([1, 0, 2], 3, 1)).toEqual([{ k: 2, q: 2 }, { k: 0, q: 1 }]);
    expect(planAcrossShards([1, 1], 3)).toBeUndefined();
  });

  it('seed: the big shelter is sharded, labelled fake, and its rows add up', () => {
    const big = seedSupply(0).find((i) => i.itemId === 'shelter-fake-big')!;
    expect(big).toMatchObject({ shards: 6, fakeSeed: true });
    expect(big.name).toMatch(/^\[FAKE\]/);
    const rows = seedSupplyRows(0).filter((r) => r.itemId === 'shelter-fake-big');
    expect(rows.find((r) => r.pk === 'shelter-fake-big')).toMatchObject({ available: 0, shards: 6 });
    expect(rows.filter((r) => String(r.pk).startsWith('SHARD#')).reduce((n, r) => n + (r.available as number), 0)).toBe(60);
  });
});

describe('sharded holds (mocked DynamoDB)', () => {
  const ddb = mockClient(DynamoDBDocumentClient);
  let repo: DynamoRepo;
  const tables = { tickets: 'T', supply: 'S', volunteers: 'V', events: 'E' };
  const cancelled = (codes: string[]) =>
    new TransactionCanceledException({ message: 'cancelled', $metadata: {}, CancellationReasons: codes.map((Code) => ({ Code })) });

  beforeEach(() => {
    ddb.reset();
    repo = new DynamoRepo(tables, new DynamoDBClient({ region: 'ap-southeast-2' }));
    ddb.on(GetCommand, { Key: { pk: 'big' } }).resolves({ Item: { shards: 3 } });
  });

  it('takes from one shard in one transaction: a conditional decrement plus the hold, nothing read first', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await repo.holdSupply('big', 't1', 1, 99)).toBe(true);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.Put).toMatchObject({ ConditionExpression: 'attribute_not_exists(pk)', Item: { itemId: 'big', allocation: [{ q: 1 }] } });
    expect(tx[1]!.Update).toMatchObject({ ConditionExpression: 'available >= :q', ExpressionAttributeValues: { ':q': 1 } });
    expect(String(tx[1]!.Update!.Key!.pk)).toMatch(/^SHARD#big#[0-2]$/);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1); // the shard count only
  });

  it('moves to the next shard when one is empty, and spreads over several when none has enough', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled(['None', 'ConditionalCheckFailed']));
    ddb.on(GetCommand, { Key: { pk: shardKey('big', 0) } }).resolves({ Item: { available: 1 } });
    ddb.on(GetCommand, { Key: { pk: shardKey('big', 1) } }).resolves({ Item: { available: 1 } });
    ddb.on(GetCommand, { Key: { pk: shardKey('big', 2) } }).resolves({ Item: { available: 1 } });
    ddb.on(TransactWriteCommand).rejectsOnce(cancelled(['None', 'ConditionalCheckFailed'])).rejectsOnce(cancelled(['None', 'ConditionalCheckFailed'])).rejectsOnce(cancelled(['None', 'ConditionalCheckFailed'])).resolves({});
    expect(await repo.holdSupply('big', 't1', 3, 99)).toBe(true);
    const calls = ddb.commandCalls(TransactWriteCommand);
    expect(calls).toHaveLength(4);
    expect(calls[3]!.args[0].input.TransactItems!.slice(1).map((i) => i.Update!.ExpressionAttributeValues![':q'])).toEqual([1, 1, 1]);
  });

  it('a ticket that already holds supply is refused at once (no second hold)', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));
    expect(await repo.holdSupply('big', 't1', 1, 99)).toBe(false);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('release gives each shard back exactly what the hold took from it', async () => {
    ddb.on(GetCommand, { Key: { pk: 'HOLD#t1' } }).resolves({ Item: { itemId: 'big', quantity: 3, expiresAt: 1, allocation: [{ k: 2, q: 2 }, { k: 0, q: 1 }] } });
    ddb.on(TransactWriteCommand).resolves({});
    expect(await repo.releaseHold('t1')).toBe(true);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx.slice(1).map((i) => [i.Update!.Key!.pk, i.Update!.ExpressionAttributeValues![':q']])).toEqual([
      [shardKey('big', 2), 2],
      [shardKey('big', 0), 1],
    ]);
  });
});
