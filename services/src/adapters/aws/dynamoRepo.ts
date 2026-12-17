import { DynamoDBClient, TransactionCanceledException, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
  DeleteCommand,
  type QueryCommandInput,
  type ScanCommandInput,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { ZONE_PRECISION } from '../../lib/geo.js';
import { log } from '../../lib/log.js';
import type { VehicleType } from '../../lib/food.js';
import { planAcrossShards, shardKey, splitIntoShards, type ShardTake } from '../../lib/shards.js';
import type { SupplyItem } from '../../lib/match.js';
import { ACTIVE_STATES, ON_RUN_STATES, TERMINAL_STATES, type TicketState } from '../../lib/states.js';
import type { ChatSession, CreateResult, ReportRecord, Repo, Ticket, TicketEvent, TransitionArgs, Volunteer } from '../../core/ports.js';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export interface Tables {
  tickets: string;
  supply: string;
  volunteers: string;
  events: string;
}

const HOLD = 'HOLD#';
/** Upper bound on pages per call, so one request cannot run away with a Lambda's time budget. */
const INVITE = 'INVITE#';
const CHAT = 'CHAT#';
const CHAT_TTL_S = 24 * 3600;

/** Zero-padded so string order is numeric order. */
export const eventSortKey = (version: number) => `v${String(version).padStart(10, '0')}`;

export const MAX_PAGES = 50;
const DEDUPE_STATES: TicketState[] = [...ACTIVE_STATES, 'stale'];

type Page = { Items?: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> };

/**
 * Follows LastEvaluatedKey until `target` items are collected or the results run out.
 * DynamoDB applies Limit BEFORE FilterExpression, so a filtered page can be short or even
 * empty while more matches remain: a single page is never treated as the whole answer.
 */
export async function collectPages(fetch: (startKey?: Record<string, unknown>) => Promise<Page>, target = Infinity) {
  const out: Record<string, unknown>[] = [];
  let key: Record<string, unknown> | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await fetch(key);
    out.push(...(r.Items ?? []));
    key = r.LastEvaluatedKey;
    if (!key || out.length >= target) return out.slice(0, target);
  }
  log.warn('page limit reached', { count: out.length });
  return out.slice(0, target);
}

/** "#st IN (:s0, :s1, ...)" for a status filter. */
function statusIn(statuses: TicketState[], prefix = 's') {
  const values: Record<string, unknown> = {};
  statuses.forEach((st, i) => (values[`:${prefix}${i}`] = st));
  return { expr: `#st IN (${statuses.map((_, i) => `:${prefix}${i}`).join(', ')})`, values };
}
const isCondFail = (e: unknown) => e instanceof TransactionCanceledException || e instanceof ConditionalCheckFailedException;

/** Build "SET #a = :a, ..." / "REMOVE #b" with names escaped (status, name etc. are reserved words). */
function updateExpr(set: Record<string, unknown>, remove: string[] = [], extraSet: string[] = []) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets = [...extraSet];
  Object.entries(set).forEach(([k, v], i) => {
    if (v === undefined) return;
    names[`#s${i}`] = k;
    values[`:s${i}`] = v;
    sets.push(`#s${i} = :s${i}`);
  });
  const removes = remove.map((k, i) => {
    names[`#r${i}`] = k;
    return `#r${i}`;
  });
  const expr = [sets.length ? `SET ${sets.join(', ')}` : '', removes.length ? `REMOVE ${removes.join(', ')}` : ''].filter(Boolean).join(' ');
  return { expr, names, values };
}

function strip<T>(item: Record<string, unknown> | undefined): T | undefined {
  if (!item) return undefined;
  const { pk: _pk, ...rest } = item;
  return rest as T;
}

/**
 * DynamoDB Repo. Every claim is a conditional write or a transaction; there is no
 * read-check-write anywhere. Status changes and their Events row commit together.
 */
export class DynamoRepo implements Repo {
  private doc: DynamoDBDocumentClient;

  constructor(
    private t: Tables,
    client = new DynamoDBClient({}),
  ) {
    this.doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  private queryAll(input: QueryCommandInput, target?: number) {
    return collectPages((k) => this.doc.send(new QueryCommand({ ...input, ExclusiveStartKey: k })), target);
  }

  private scanAll(input: ScanCommandInput, target?: number) {
    return collectPages((k) => this.doc.send(new ScanCommand({ ...input, ExclusiveStartKey: k })), target);
  }

  /**
   * Events sort by the ticket version the change was made from, not by time: two changes in the
   * same millisecond (or on Lambdas with skewed clocks) still list in the order they happened.
   * The condition means a second write for the same version cancels its whole transaction (a lost
   * race the caller already handles) instead of overwriting an audit event.
   */
  private eventPut(e: TicketEvent, version: number): TxItem {
    return {
      Put: { TableName: this.t.events, Item: { ...e, sk: eventSortKey(version) }, ConditionExpression: 'attribute_not_exists(sk)' },
    };
  }

  async getReport(reportId: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.tickets, Key: { pk: `REPORT#${reportId}` }, ConsistentRead: true }));
    return strip<ReportRecord>(r.Item);
  }

  async putReportIfAbsent(r: ReportRecord) {
    try {
      await this.doc.send(
        new PutCommand({ TableName: this.t.tickets, Item: { pk: `REPORT#${r.reportId}`, ...r }, ConditionExpression: 'attribute_not_exists(pk)' }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async findOpenTicketsInCells(cells: string[]) {
    const candidates = await this.listOpenInCells(cells, DEDUPE_STATES);
    // GSI is eventually consistent: re-read each candidate strongly.
    const full = await Promise.all(candidates.map((t) => this.getTicket(t.ticketId)));
    // A food run is never a duplicate target: a report at a caterer's door is its own ticket.
    return full.filter((t): t is Ticket => !!t && DEDUPE_STATES.includes(t.status) && !t.food);
  }

  async listOpenInCells(cells: string[], statuses?: TicketState[]) {
    const f = statuses?.length ? statusIn(statuses) : undefined;
    const pages = await Promise.all(
      [...new Set(cells)].map((c) => {
        const zone = c.slice(0, ZONE_PRECISION);
        // The partition is the zone; finer cells narrow the read with the sort key, not a filter.
        const key = c.length === 7 ? ' AND geohash7 = :c' : c.length > ZONE_PRECISION ? ' AND begins_with(geohash7, :c)' : '';
        return this.queryAll({
          TableName: this.t.tickets,
          IndexName: 'byOpenZone',
          KeyConditionExpression: `openZone = :z${key}`,
          ...(f && { FilterExpression: f.expr, ExpressionAttributeNames: { '#st': 'status' } }),
          ExpressionAttributeValues: { ':z': zone, ...(key && { ':c': c }), ...f?.values },
        });
      }),
    );
    const byId = new Map(pages.flat().map((i) => [i.ticketId as string, strip<Ticket>(i)!]));
    return [...byId.values()];
  }

  async listByStatus(statuses: TicketState[], opts: { limit?: number; holdItemId?: string; queue?: 'P0' | 'P2' } = {}) {
    const limit = opts.limit ?? 100;
    const filters: string[] = [];
    const values: Record<string, unknown> = {};
    if (opts.holdItemId) {
      filters.push('supplyHold.itemId = :h');
      values[':h'] = opts.holdItemId;
    }
    if (opts.queue) {
      // queueAll keeps paging until `limit` matches, so the filter never hides older P0 tickets.
      filters.push(opts.queue === 'P0' ? '#q = :p0' : '(attribute_not_exists(#q) OR #q <> :p0)');
      values[':p0'] = 'P0';
    }
    const pages = await Promise.all(
      statuses.map((st) =>
        this.queryAll(
          {
            TableName: this.t.tickets,
            IndexName: 'byStatus',
            KeyConditionExpression: '#st = :s',
            ScanIndexForward: false,
            ...(filters.length && { FilterExpression: filters.join(' AND ') }),
            ExpressionAttributeNames: { '#st': 'status', ...(opts.queue && { '#q': 'queue' }) },
            ExpressionAttributeValues: { ':s': st, ...values },
          },
          limit,
        ),
      ),
    );
    return pages
      .flat()
      .map((i) => strip<Ticket>(i)!)
      .sort((x, y) => y.createdAt - x.createdAt)
      .slice(0, limit);
  }

  async createTicketWithLocks(ticket: Ticket, cells: string[], lockMs: number, event: TicketEvent): Promise<CreateResult> {
    const now = ticket.createdAt;
    const items: TxItem[] = [
      ...cells.map(
        (c): TxItem => ({
          Put: {
            TableName: this.t.tickets,
            Item: { pk: `LOCK#${c}`, expiresAt: now + lockMs },
            // The lock stores its own expiry and the condition checks it; TTL deletion can lag 48 h.
            ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now',
            ExpressionAttributeValues: { ':now': now },
          },
        }),
      ),
      { Put: { TableName: this.t.tickets, Item: { pk: ticket.ticketId, ...ticket }, ConditionExpression: 'attribute_not_exists(pk)' } },
      this.eventPut(event, ticket.version),
    ];
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
      return { kind: 'created', ticket };
    } catch (e) {
      if (isCondFail(e)) return { kind: 'locked' };
      throw e;
    }
  }

  async createFoodRun(ticket: Ticket, event: TicketEvent) {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: this.t.tickets, Item: { pk: ticket.ticketId, ...ticket }, ConditionExpression: 'attribute_not_exists(pk)' } },
            this.eventPut(event, ticket.version),
          ],
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async listDonorListings(donorId: string, limit: number) {
    const items = await this.queryAll(
      {
        TableName: this.t.tickets,
        IndexName: 'byDonor',
        KeyConditionExpression: 'donorId = :d',
        ScanIndexForward: false,
        ExpressionAttributeValues: { ':d': donorId },
      },
      limit,
    );
    return items.map((i) => strip<Ticket>(i)!);
  }

  async confirmDuplicate(ticketId: string, confirmedAtMs: number, nowMs: number, flagChild: boolean) {
    const open = [...ACTIVE_STATES, 'stale'];
    const vals: Record<string, unknown> = { ':one': 1, ':three': 3, ':now': nowMs };
    open.forEach((s, i) => (vals[`:o${i}`] = s));
    let expr = 'SET reportCount = reportCount + :one, priority = priority + :three, version = version + :one, updatedAt = :now';
    if (flagChild) {
      expr += ', safeguarding = :t, reporterFlaggedChild = :t';
      vals[':t'] = true;
    }
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.tickets,
          Key: { pk: ticketId },
          UpdateExpression: expr,
          ConditionExpression: `#st IN (${open.map((_, i) => `:o${i}`).join(', ')})`,
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: vals,
        }),
      );
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
    // A confirmation resets the freshness clock, but never moves it backwards.
    await this.doc
      .send(
        new UpdateCommand({
          TableName: this.t.tickets,
          Key: { pk: ticketId },
          UpdateExpression: 'SET lastConfirmedAt = :c',
          ConditionExpression: 'lastConfirmedAt < :c',
          ExpressionAttributeValues: { ':c': confirmedAtMs },
        }),
      )
      .catch((e) => {
        if (!isCondFail(e)) throw e;
      });
    return true;
  }

  async getTicket(ticketId: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.tickets, Key: { pk: ticketId }, ConsistentRead: true }));
    return strip<Ticket>(r.Item);
  }

  async transition(a: TransitionArgs) {
    let from = a.from;
    let baseVersion = a.expectedVersion;
    if (from.length > 1 || baseVersion === undefined) {
      const cur = await this.getTicket(a.ticketId);
      if (!cur || !from.includes(cur.status)) return undefined;
      from = [cur.status];
      baseVersion ??= cur.version;
    }
    const fromState = from[0]!;
    // A closed ticket leaves the sparse byOpenZone index, so geo queries never read it again.
    const remove = [...new Set([...((a.remove ?? []) as string[]), ...(TERMINAL_STATES.has(a.to) ? ['openZone'] : [])])];
    const u = updateExpr({ ...(a.set ?? {}), status: a.to, updatedAt: a.nowMs }, remove, ['version = version + :one']);
    let cond = '#st = :from';
    u.names['#st'] = 'status';
    u.values[':from'] = fromState;
    u.values[':one'] = 1;
    if (a.expectedVersion !== undefined) {
      cond += ' AND version = :ver';
      u.values[':ver'] = a.expectedVersion;
    }
    // Release in the same commit, so a failure can never leave a volunteer holding a finished ticket.
    // A transaction has no conditional no-op, so read first (strongly consistent) and release only those
    // still holding this ticket; the condition stays, and a holder cannot claim another ticket meanwhile.
    const claims = new Set(a.claimVolunteers ?? []);
    const holders = (
      await Promise.all(
        [...new Set(a.releaseVolunteers ?? [])]
          .filter((v) => !claims.has(v))
          .map(async (v) => {
            const r = await this.doc.send(new GetCommand({ TableName: this.t.volunteers, Key: { volunteerId: v }, ConsistentRead: true, ProjectionExpression: 'activeTicketId' }));
            return r.Item?.activeTicketId === a.ticketId ? v : undefined;
          }),
      )
    ).filter((v): v is string => v !== undefined);
    const items: TxItem[] = [
      {
        Update: {
          TableName: this.t.tickets,
          Key: { pk: a.ticketId },
          UpdateExpression: u.expr,
          ConditionExpression: cond,
          ExpressionAttributeNames: u.names,
          ExpressionAttributeValues: u.values,
        },
      },
      ...(a.claimVolunteers ?? []).map(
        (v): TxItem => ({
          Update: {
            TableName: this.t.volunteers,
            Key: { volunteerId: v },
            UpdateExpression: 'SET activeTicketId = :t',
            // One volunteer cannot hold two tickets.
            ConditionExpression: 'attribute_exists(volunteerId) AND (attribute_not_exists(activeTicketId) OR activeTicketId = :t)',
            ExpressionAttributeValues: { ':t': a.ticketId },
          },
        }),
      ),
      ...holders.map(
        (v): TxItem => ({
          Update: {
            TableName: this.t.volunteers,
            Key: { volunteerId: v },
            UpdateExpression: 'REMOVE activeTicketId',
            ConditionExpression: 'activeTicketId = :t', // ownership: never clear another ticket's claim
            ExpressionAttributeValues: { ':t': a.ticketId },
          },
        }),
      ),
      this.eventPut({ ...a.event, ticketId: a.ticketId, fromState, toState: a.to, timestamp: a.nowMs }, baseVersion + 1),
    ];
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (e) {
      if (isCondFail(e)) return undefined;
      throw e;
    }
    return this.getTicket(a.ticketId);
  }

  async updateIfVersion(ticketId: string, expectedVersion: number, set: Partial<Ticket>, nowMs: number, remove: (keyof Ticket)[] = []) {
    const u = updateExpr({ ...set, updatedAt: nowMs }, remove as string[], ['version = version + :one']);
    u.values[':one'] = 1;
    u.values[':ver'] = expectedVersion;
    try {
      const r = await this.doc.send(
        new UpdateCommand({
          TableName: this.t.tickets,
          Key: { pk: ticketId },
          UpdateExpression: u.expr,
          ConditionExpression: 'version = :ver',
          ExpressionAttributeNames: u.names,
          ExpressionAttributeValues: u.values,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return strip<Ticket>(r.Attributes);
    } catch (e) {
      if (isCondFail(e)) return undefined;
      throw e;
    }
  }

  async setTeamPosition(ticketId: string, volunteerId: string, lat: number, lng: number, nowMs: number, minGapMs: number) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.tickets,
          Key: { pk: ticketId },
          UpdateExpression: 'SET teamPosition = :p',
          ConditionExpression: `contains(#team, :v) AND #s IN (${ON_RUN_STATES.map((_, i) => `:s${i}`).join(', ')}) AND (attribute_not_exists(teamPosition) OR teamPosition.#at <= :cut)`,
          ExpressionAttributeNames: { '#team': 'team', '#s': 'status', '#at': 'at' },
          ExpressionAttributeValues: { ':p': { lat, lng, at: nowMs, by: volunteerId }, ':v': volunteerId, ':cut': nowMs - minGapMs, ...Object.fromEntries(ON_RUN_STATES.map((s, i) => [`:s${i}`, s])) },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async listSupplyInZones(zones: string[], opts: { dispatchableAt?: number } = {}) {
    const now = opts.dispatchableAt;
    const pages = await Promise.all(
      [...new Set(zones)].map((z) =>
        this.queryAll({
          TableName: this.t.supply,
          IndexName: 'byZone',
          KeyConditionExpression: '#z = :z',
          ...(now !== undefined && {
            // Sharded parents hold no stock themselves (available 0): keep them and sum their shards.
            FilterExpression:
              '(available > :zero OR attribute_exists(shards)) AND (attribute_not_exists(active) OR active = :t) AND (attribute_not_exists(safeUntil) OR safeUntil > :now)',
          }),
          ExpressionAttributeNames: { '#z': 'zone' },
          ExpressionAttributeValues: { ':z': z, ...(now !== undefined && { ':zero': 0, ':t': true, ':now': now }) },
        }),
      ),
    );
    const items = pages.flat().map((i) => strip<SupplyItem>(i)!);
    // Sharded shelters: stock is the sum of their shards (a hint for matching; holds are conditional).
    await Promise.all(
      items
        .filter((i) => i.shards)
        .map(async (i) => {
          i.available = (await this.shardCounts(i.itemId, i.shards!)).reduce((a, b) => a + b, 0);
        }),
    );
    return now === undefined ? items : items.filter((i) => i.available > 0);
  }

  async getSupply(itemId: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.supply, Key: { pk: itemId }, ConsistentRead: true }));
    const i = strip<SupplyItem>(r.Item);
    if (!i?.type) return undefined; // hold and shard rows are not supply items
    if (i.shards) i.available = (await this.shardCounts(i.itemId, i.shards)).reduce((a, b) => a + b, 0);
    return i;
  }

  async setSupplyStock(itemId: string, available: number, active: boolean, nowMs: number) {
    const cfg = await this.doc.send(new GetCommand({ TableName: this.t.supply, Key: { pk: itemId }, ProjectionExpression: 'shards' }));
    const n = cfg.Item?.shards as number | undefined; // configuration, not stock (see holdSupply)
    const parent: TxItem = {
      Update: {
        TableName: this.t.supply,
        Key: { pk: itemId },
        UpdateExpression: n ? 'SET lastConfirmed = :now, active = :a' : 'SET available = :n, lastConfirmed = :now, active = :a',
        ConditionExpression: 'attribute_exists(#type)', // a real supply item, never a hold or shard row
        ExpressionAttributeNames: { '#type': 'type' },
        ExpressionAttributeValues: { ':now': nowMs, ':a': active, ...(n ? {} : { ':n': available }) },
      },
    };
    const shards: TxItem[] = n
      ? splitIntoShards(available, n).map((q, k) => ({
          Update: { TableName: this.t.supply, Key: { pk: shardKey(itemId, k) }, UpdateExpression: 'SET available = :q', ExpressionAttributeValues: { ':q': q } },
        }))
      : [];
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: [parent, ...shards] }));
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  private async shardCounts(itemId: string, n: number): Promise<number[]> {
    const rows = await Promise.all(
      Array.from({ length: n }, (_, k) => this.doc.send(new GetCommand({ TableName: this.t.supply, Key: { pk: shardKey(itemId, k) }, ProjectionExpression: 'available' }))),
    );
    return rows.map((r) => (r.Item?.available as number | undefined) ?? 0);
  }

  /** One transaction: take from the given shards (each conditional) and create the hold. */
  private async holdFromShards(itemId: string, ticketId: string, quantity: number, expiresAt: number, takes: ShardTake[]): Promise<'ok' | 'no_stock' | 'held'> {
    // A conflict with a concurrent transaction is not "no stock": retry the same take, briefly.
    for (let attempt = 0; ; attempt++) {
      const r = await this.tryHoldFromShards(itemId, ticketId, quantity, expiresAt, takes);
      if (r !== 'conflict' || attempt >= 4) return r === 'conflict' ? 'no_stock' : r;
      await new Promise((ok) => setTimeout(ok, 5 + Math.random() * 20 * (attempt + 1)));
    }
  }

  private async tryHoldFromShards(itemId: string, ticketId: string, quantity: number, expiresAt: number, takes: ShardTake[]): Promise<'ok' | 'no_stock' | 'held' | 'conflict'> {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.t.supply,
                Item: { pk: `${HOLD}${ticketId}`, ticketId, itemId, quantity, expiresAt, allocation: takes },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            ...takes.map(({ k, q }) => ({
              Update: {
                TableName: this.t.supply,
                Key: { pk: shardKey(itemId, k) },
                UpdateExpression: 'SET available = available - :q',
                ConditionExpression: 'available >= :q',
                ExpressionAttributeValues: { ':q': q },
              },
            })),
          ],
        }),
      );
      return 'ok';
    } catch (e) {
      if (e instanceof TransactionCanceledException) {
        const codes = (e.CancellationReasons ?? []).map((r) => r.Code);
        // Item 0 is the hold: if that failed, this ticket already has one.
        if (codes[0] === 'ConditionalCheckFailed') return 'held';
        if (codes.includes('ConditionalCheckFailed')) return 'no_stock';
        return 'conflict';
      }
      throw e;
    }
  }

  private async holdSharded(itemId: string, n: number, ticketId: string, quantity: number, expiresAt: number) {
    // Try single shards from a random start, so concurrent holds land on different items.
    const start = Math.floor(Math.random() * n);
    for (let i = 0; i < n; i++) {
      const r = await this.holdFromShards(itemId, ticketId, quantity, expiresAt, [{ k: (start + i) % n, q: quantity }]);
      if (r !== 'no_stock') return r === 'ok';
    }
    // No single shard has enough (for example a family of 4): take from several, all or nothing.
    for (let attempt = 0; attempt < 3; attempt++) {
      const plan = planAcrossShards(await this.shardCounts(itemId, n), quantity, start);
      if (!plan) return false;
      const r = await this.holdFromShards(itemId, ticketId, quantity, expiresAt, plan);
      if (r !== 'no_stock') return r === 'ok';
    }
    return false;
  }

  async holdSupply(itemId: string, ticketId: string, quantity: number, expiresAt: number) {
    // The shard count is configuration, not stock: reading it first is not a read-check-write.
    const cfg = await this.doc.send(new GetCommand({ TableName: this.t.supply, Key: { pk: itemId }, ProjectionExpression: 'shards' }));
    const n = cfg.Item?.shards as number | undefined;
    if (n) return this.holdSharded(itemId, n, ticketId, quantity, expiresAt);
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.t.supply,
                Key: { pk: itemId },
                UpdateExpression: 'SET available = available - :q',
                ConditionExpression: 'available >= :q',
                ExpressionAttributeValues: { ':q': quantity },
              },
            },
            {
              Put: {
                TableName: this.t.supply,
                Item: { pk: `${HOLD}${ticketId}`, ticketId, itemId, quantity, expiresAt },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
          ],
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  private async getHold(ticketId: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.supply, Key: { pk: `${HOLD}${ticketId}` }, ConsistentRead: true }));
    return r.Item as { itemId: string; quantity: number; expiresAt: number; allocation?: ShardTake[] } | undefined;
  }

  async releaseHold(ticketId: string) {
    const h = await this.getHold(ticketId);
    if (!h) return false;
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            { Delete: { TableName: this.t.supply, Key: { pk: `${HOLD}${ticketId}` }, ConditionExpression: 'attribute_exists(pk)' } },
            // A sharded hold gives back exactly what it took, to the shards it took it from.
            ...(h.allocation ?? [{ k: -1, q: h.quantity }]).map(({ k, q }) => ({
              Update: {
                TableName: this.t.supply,
                Key: { pk: k < 0 ? h.itemId : shardKey(h.itemId, k) },
                UpdateExpression: 'SET available = available + :q',
                ExpressionAttributeValues: { ':q': q },
              },
            })),
          ],
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async consumeHold(ticketId: string) {
    try {
      await this.doc.send(new DeleteCommand({ TableName: this.t.supply, Key: { pk: `${HOLD}${ticketId}` }, ConditionExpression: 'attribute_exists(pk)' }));
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async extendHold(ticketId: string, expiresAt: number) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.supply,
          Key: { pk: `${HOLD}${ticketId}` },
          UpdateExpression: 'SET expiresAt = :e',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':e': expiresAt },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async listExpiredHolds(nowMs: number) {
    const items = await this.scanAll({
      TableName: this.t.supply,
      FilterExpression: 'begins_with(pk, :h) AND expiresAt <= :n',
      ExpressionAttributeValues: { ':h': HOLD, ':n': nowMs },
    });
    return items.map((i) => ({ ticketId: i.ticketId as string, itemId: i.itemId as string }));
  }

  async getVolunteer(volunteerId: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.volunteers, Key: { volunteerId }, ConsistentRead: true }));
    return r.Item as Volunteer | undefined;
  }

  async registerVolunteer(v: Volunteer) {
    try {
      await this.doc.send(new PutCommand({ TableName: this.t.volunteers, Item: v, ConditionExpression: 'attribute_not_exists(volunteerId)' }));
      return v;
    } catch (e) {
      if (!isCondFail(e)) throw e;
      return (await this.getVolunteer(v.volunteerId))!;
    }
  }

  async listVolunteers() {
    // Pairing invites share the table under INVITE#<hash>: never list them as volunteers.
    return (await this.scanAll({
      TableName: this.t.volunteers,
      FilterExpression: 'NOT begins_with(volunteerId, :inv)',
      ExpressionAttributeValues: { ':inv': INVITE },
    })) as unknown as Volunteer[];
  }

  async createBuddyInvite(inviterId: string, codeHash: string, nowMs: number, expiresAt: number) {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.t.volunteers,
          Item: { volunteerId: `${INVITE}${codeHash}`, inviterId, expiresAt, ttl: Math.ceil(expiresAt / 1000) + 3600 },
          // Reuse a hash only once its invite has expired (TTL deletion can lag).
          ConditionExpression: 'attribute_not_exists(volunteerId) OR expiresAt < :now',
          ExpressionAttributeValues: { ':now': nowMs },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async getBuddyInvite(codeHash: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.volunteers, Key: { volunteerId: `${INVITE}${codeHash}` }, ConsistentRead: true }));
    return r.Item ? { inviterId: r.Item.inviterId as string, expiresAt: r.Item.expiresAt as number } : undefined;
  }

  async pairVolunteers(codeHash: string, inviterId: string, joinerId: string, nowMs: number) {
    if (inviterId === joinerId) return false;
    const free = 'approved = :t AND attribute_not_exists(buddyId) AND attribute_not_exists(activeTicketId)';
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: this.t.volunteers,
                Key: { volunteerId: `${INVITE}${codeHash}` },
                ConditionExpression: 'inviterId = :i AND expiresAt > :now',
                ExpressionAttributeValues: { ':i': inviterId, ':now': nowMs },
              },
            },
            {
              Update: {
                TableName: this.t.volunteers,
                Key: { volunteerId: inviterId },
                UpdateExpression: 'SET buddyId = :b',
                ConditionExpression: free,
                ExpressionAttributeValues: { ':b': joinerId, ':t': true },
              },
            },
            {
              Update: {
                TableName: this.t.volunteers,
                Key: { volunteerId: joinerId },
                UpdateExpression: 'SET buddyId = :b, buddyJoinFails = :zero',
                ConditionExpression: free,
                ExpressionAttributeValues: { ':b': inviterId, ':t': true, ':zero': 0 },
              },
            },
          ],
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async unpairVolunteers(a: string, b: string) {
    const leave = (me: string, other: string) => ({
      Update: {
        TableName: this.t.volunteers,
        Key: { volunteerId: me },
        UpdateExpression: 'REMOVE buddyId',
        ConditionExpression: 'buddyId = :o AND attribute_not_exists(activeTicketId)',
        ExpressionAttributeValues: { ':o': other },
      },
    });
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: [leave(a, b), leave(b, a)] }));
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async countBuddyJoinFailure(volunteerId: string, max: number) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.volunteers,
          Key: { volunteerId },
          UpdateExpression: 'ADD buddyJoinFails :one',
          ConditionExpression: 'attribute_exists(volunteerId) AND (attribute_not_exists(buddyJoinFails) OR buddyJoinFails < :max)',
          ExpressionAttributeValues: { ':one': 1, ':max': max },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  /** `byArea` (areaZone, volunteerId) for each zone; availability filtered on the server, every page read. */
  async listAvailableVolunteersInZones(zones: string[], opts: { verifiedOnly: boolean; seenSince: number }) {
    const out: Volunteer[] = [];
    for (const zone of new Set(zones)) {
      const items = await this.queryAll({
        TableName: this.t.volunteers,
        IndexName: 'byArea',
        KeyConditionExpression: 'areaZone = :z',
        FilterExpression: `approved = :t AND attribute_not_exists(activeTicketId) AND areaSeenAt >= :since${opts.verifiedOnly ? ' AND verified = :t' : ''}`,
        ExpressionAttributeValues: { ':z': zone, ':t': true, ':since': opts.seenSince },
      });
      out.push(...(items as unknown as Volunteer[]));
    }
    return out;
  }

  async setVolunteerArea(volunteerId: string, cell: string, zone: string, atMs: number) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.volunteers,
          Key: { volunteerId },
          UpdateExpression: 'SET areaCell = :c, areaZone = :z, areaSeenAt = :at',
          ConditionExpression: 'attribute_exists(volunteerId)',
          ExpressionAttributeValues: { ':c': cell, ':z': zone, ':at': atMs },
        }),
      );
    } catch (e) {
      if (!isCondFail(e)) throw e;
    }
  }

  async setVolunteerApproval(volunteerId: string, approved: boolean, verified: boolean, kind: Volunteer['kind'], vehicleType: VehicleType) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.volunteers,
          Key: { volunteerId },
          UpdateExpression: 'SET approved = :a, verified = :v, kind = :k, vehicleType = :vt',
          // Donor and volunteer records never change into each other. (DynamoDB cannot compare two comparisons.)
          ConditionExpression:
            kind === 'donor' ? 'attribute_exists(volunteerId) AND kind = :donor' : 'attribute_exists(volunteerId) AND (attribute_not_exists(kind) OR kind <> :donor)',
          ExpressionAttributeValues: { ':a': approved, ':v': verified, ':k': kind, ':vt': vehicleType, ':donor': 'donor' },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  async listEvents(ticketId: string) {
    const items = await this.queryAll({ TableName: this.t.events, KeyConditionExpression: 'ticketId = :t', ExpressionAttributeValues: { ':t': ticketId } });
    return items.map(({ sk: _sk, ...e }) => e as unknown as TicketEvent);
  }

  async getChat(senderHash: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.t.tickets, Key: { pk: `${CHAT}${senderHash}` }, ConsistentRead: true }));
    if (!r.Item) return undefined;
    const { pk: _pk, ttl: _ttl, ...rest } = r.Item;
    return rest as ChatSession;
  }

  async putChat(s: ChatSession, expectedVersion: number | undefined) {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.t.tickets,
          // TTL (seconds) clears abandoned drafts; lat/lng here are deleted with the item.
          Item: { pk: `${CHAT}${s.senderHash}`, ...s, version: (expectedVersion ?? 0) + 1, ttl: Math.floor(s.updatedAt / 1000) + CHAT_TTL_S },
          ConditionExpression: expectedVersion === undefined ? 'attribute_not_exists(pk)' : 'version = :v',
          ...(expectedVersion === undefined ? {} : { ExpressionAttributeValues: { ':v': expectedVersion } }),
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }

  /** Sparse `byPhone` index: only donors who registered a WhatsApp number carry phoneHash. */
  async findDonorsByPhoneHash(phoneHash: string) {
    const items = await this.queryAll({
      TableName: this.t.volunteers,
      IndexName: 'byPhone',
      KeyConditionExpression: 'phoneHash = :p',
      ExpressionAttributeValues: { ':p': phoneHash },
    });
    return items as unknown as Volunteer[];
  }

  async setDonorPhone(volunteerId: string, phoneHash: string) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.volunteers,
          Key: { volunteerId },
          UpdateExpression: 'SET phoneHash = :p',
          ConditionExpression: 'kind = :donor AND (attribute_not_exists(phoneHash) OR phoneHash = :p)',
          ExpressionAttributeValues: { ':p': phoneHash, ':donor': 'donor' },
        }),
      );
      return true;
    } catch (e) {
      if (isCondFail(e)) return false;
      throw e;
    }
  }
}
