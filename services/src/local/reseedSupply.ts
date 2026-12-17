/**
 * Rewrite the live Supply table with the current [FAKE] seed (the stack writes it only on create).
 *   AWS_PROFILE=... AWS_REGION=... npx tsx services/src/local/reseedSupply.ts <SupplyTable>
 * Refuses if any row is not [FAKE] seed or would be left behind. Resets [FAKE] stock counts.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { seedSupplyRows } from '../seed.js';
const table = process.argv[2];
if (!table) throw new Error('usage: reseedSupply.ts <SupplyTable>');
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const old: Record<string, unknown>[] = [];
let key: Record<string, unknown> | undefined;
do { const r = await doc.send(new ScanCommand({ TableName: table, ExclusiveStartKey: key })); old.push(...(r.Items ?? [])); key = r.LastEvaluatedKey; } while (key);
const rows = seedSupplyRows(Date.now());
const newKeys = new Set(rows.map((r) => r.pk));
const nonFake = old.filter((r) => !r.fakeSeed);
const orphans = old.filter((r) => !newKeys.has(r.pk as string));
if (nonFake.length) throw new Error(`refusing: ${nonFake.length} rows are not [FAKE] seed`);
if (orphans.length) throw new Error(`refusing: ${orphans.length} rows would be left behind: ${orphans.map((r) => r.pk).join(',')}`);
for (let i = 0; i < rows.length; i += 25) {
  let items: Record<string, unknown>[] = rows.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
  for (let tries = 0; items.length && tries < 5; tries++) {
    const r = await doc.send(new BatchWriteCommand({ RequestItems: { [table]: items as never } }));
    items = (r.UnprocessedItems?.[table] ?? []) as never;
  }
  if (items.length) throw new Error('unprocessed rows left');
}
console.error(`before: ${old.length} rows; wrote ${rows.length} rows`);
