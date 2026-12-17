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
import type { SupplyItem } from '../../lib/match.js';
import { ACTIVE_STATES, TERMINAL_STATES, type TicketState } from '../../lib/states.js';
import type { CreateResult, ReportRecord, Repo, Ticket, TicketEvent, TransitionArgs, Volunteer } from '../../core/ports.js';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export interface Tables {
  tickets: string;
  supply: string;
  volunteers: string;
  events: string;
}

const HOLD = 'HOLD#';
/** Upper bound on pages per call, so one request cannot run away with a Lambda's time budget. */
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
    return full.filter((t): t is Ticket => !!t && DEDUPE_STATES.includes(t.status));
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

  async listByStatus(statuses: TicketState[], opts: { limit?: number; holdItemId?: string } = {}) {
    const limit = opts.limit ?? 100;
    const pages = await Promise.all(
      statuses.map((st) =>
        this.queryAll(
          {
            TableName: this.t.tickets,
            IndexName: 'byStatus',
            KeyConditionExpression: '#st = :s',
            ScanIndexForward: false,
            ...(opts.holdItemId && { FilterExpression: 'supplyHold.itemId = :h' }),
            ExpressionAttributeNames: { '#st': 'status' },
            ExpressionAttributeValues: { ':s': st, ...(opts.holdItemId && { ':h': opts.holdItemId }) },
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
      this.eventPut({ ...a.event, ticketId: a.ticketId, fromState, toState: a.to, timestamp: a.nowMs }, baseVersion + 1),
    ];
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (e) {
      if (isCondFail(e)) return undefined;
      throw e;
    }
    // Releases are conditional no-ops if the volunteer has already moved on, so they run after the commit.
    await Promise.all(
      (a.releaseVolunteers ?? []).map((v) =>
        this.doc
          .send(
            new UpdateCommand({
              TableName: this.t.volunteers,
              Key: { volunteerId: v },
              UpdateExpression: 'REMOVE activeTicketId',
              ConditionExpression: 'activeTicketId = :t',
              ExpressionAttributeValues: { ':t': a.ticketId },
            }),
          )
          .catch((e) => {
            if (!isCondFail(e)) throw e;
          }),
      ),
    );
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

  async listSupplyInZones(zones: string[], opts: { dispatchableAt?: number } = {}) {
    const now = opts.dispatchableAt;
    const pages = await Promise.all(
      [...new Set(zones)].map((z) =>
        this.queryAll({
          TableName: this.t.supply,
          IndexName: 'byZone',
          KeyConditionExpression: '#z = :z',
          ...(now !== undefined && {
            FilterExpression: 'available > :zero AND (attribute_not_exists(active) OR active = :t) AND (attribute_not_exists(safeUntil) OR safeUntil > :now)',
          }),
          ExpressionAttributeNames: { '#z': 'zone' },
          ExpressionAttributeValues: { ':z': z, ...(now !== undefined && { ':zero': 0, ':t': true, ':now': now }) },
        }),
      ),
    );
    return pages.flat().map((i) => strip<SupplyItem>(i)!);
  }

  async holdSupply(itemId: string, ticketId: string, quantity: number, expiresAt: number) {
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
    return r.Item as { itemId: string; quantity: number; expiresAt: number } | undefined;
  }

  async releaseHold(ticketId: string) {
    const h = await this.getHold(ticketId);
    if (!h) return false;
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            { Delete: { TableName: this.t.supply, Key: { pk: `${HOLD}${ticketId}` }, ConditionExpression: 'attribute_exists(pk)' } },
            {
              Update: {
                TableName: this.t.supply,
                Key: { pk: h.itemId },
                UpdateExpression: 'SET available = available + :q',
                ExpressionAttributeValues: { ':q': h.quantity },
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
    return (await this.scanAll({ TableName: this.t.volunteers })) as unknown as Volunteer[];
  }

  async listAvailableVolunteers(verifiedOnly: boolean) {
    const items = await this.scanAll({
      TableName: this.t.volunteers,
      FilterExpression: `approved = :t AND attribute_not_exists(activeTicketId)${verifiedOnly ? ' AND verified = :t' : ''}`,
      ExpressionAttributeValues: { ':t': true },
    });
    return items as unknown as Volunteer[];
  }

  async setVolunteerApproval(volunteerId: string, approved: boolean, verified: boolean, kind: Volunteer['kind']) {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.t.volunteers,
          Key: { volunteerId },
          UpdateExpression: 'SET approved = :a, verified = :v, kind = :k',
          ConditionExpression: 'attribute_exists(volunteerId)',
          ExpressionAttributeValues: { ':a': approved, ':v': verified, ':k': kind },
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
}
