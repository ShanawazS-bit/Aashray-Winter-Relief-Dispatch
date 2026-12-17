import type { VehicleType } from '../../lib/food.js';
import type { SupplyItem } from '../../lib/match.js';
import { ZONE_PRECISION } from '../../lib/geo.js';
import { ACTIVE_STATES, ON_RUN_STATES, TERMINAL_STATES, type TicketState } from '../../lib/states.js';
import type {
  ChatSession,
  CreateResult,
  ReportRecord,
  Repo,
  Ticket,
  TicketEvent,
  TransitionArgs,
  Volunteer,
} from '../../core/ports.js';

const clone = <T>(v: T): T => structuredClone(v);

/**
 * In-memory Repo for tests and local dev. Each method is synchronous inside, so it
 * is atomic with respect to other calls: the same guarantee DynamoDB conditional
 * writes and transactions give the AWS adapter.
 */
export class MemoryRepo implements Repo {
  tickets = new Map<string, Ticket>();
  reports = new Map<string, ReportRecord>();
  locks = new Map<string, number>();
  supply = new Map<string, SupplyItem>();
  holds = new Map<string, { itemId: string; quantity: number; expiresAt: number }>();
  volunteers = new Map<string, Volunteer>();
  events: TicketEvent[] = [];
  chats = new Map<string, ChatSession>();

  async getReport(reportId: string) {
    const r = this.reports.get(reportId);
    return r && clone(r);
  }

  async putReportIfAbsent(r: ReportRecord) {
    if (this.reports.has(r.reportId)) return false;
    this.reports.set(r.reportId, clone(r));
    return true;
  }

  async findOpenTicketsInCells(cells: string[]) {
    return (await this.listOpenInCells(cells, [...ACTIVE_STATES, 'stale'])).filter((t) => !t.food);
  }

  /** Same semantics as the sparse byOpenZone index: only tickets that still carry openZone. */
  async listOpenInCells(cells: string[], statuses?: TicketState[]) {
    const st = statuses && new Set(statuses);
    return [...this.tickets.values()]
      .filter((t) => t.openZone && cells.some((c) => t.openZone === c.slice(0, ZONE_PRECISION) && t.geohash7.startsWith(c)))
      .filter((t) => !st || st.has(t.status))
      .map(clone);
  }

  async createTicketWithLocks(ticket: Ticket, cells: string[], lockMs: number, event: TicketEvent): Promise<CreateResult> {
    const now = ticket.createdAt;
    if (cells.some((c) => (this.locks.get(c) ?? 0) > now)) return { kind: 'locked' };
    if (this.tickets.has(ticket.ticketId)) return { kind: 'locked' };
    for (const c of cells) this.locks.set(c, now + lockMs);
    this.tickets.set(ticket.ticketId, clone(ticket));
    this.events.push(clone(event));
    return { kind: 'created', ticket: clone(ticket) };
  }

  async createFoodRun(ticket: Ticket, event: TicketEvent) {
    if (this.tickets.has(ticket.ticketId)) return false;
    this.tickets.set(ticket.ticketId, clone(ticket));
    this.events.push(clone(event));
    return true;
  }

  async listDonorListings(donorId: string, limit: number) {
    return [...this.tickets.values()]
      .filter((t) => t.donorId === donorId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(clone);
  }

  async confirmDuplicate(ticketId: string, confirmedAtMs: number, nowMs: number, flagChild: boolean) {
    const t = this.tickets.get(ticketId);
    if (!t || !(ACTIVE_STATES.has(t.status) || t.status === 'stale')) return false;
    t.reportCount += 1;
    t.priority += 3;
    t.lastConfirmedAt = Math.max(t.lastConfirmedAt, confirmedAtMs);
    if (flagChild) {
      t.safeguarding = true;
      t.reporterFlaggedChild = true;
    }
    t.updatedAt = nowMs;
    t.version += 1;
    return true;
  }

  async getTicket(ticketId: string) {
    const t = this.tickets.get(ticketId);
    return t && clone(t);
  }

  async listByStatus(statuses: TicketState[], opts: { limit?: number; holdItemId?: string; queue?: 'P0' | 'P2' } = {}) {
    const set = new Set(statuses);
    const inQueue = (t: Ticket) => !opts.queue || (opts.queue === 'P0') === (t.queue === 'P0');
    return [...this.tickets.values()]
      .filter((t) => set.has(t.status) && (!opts.holdItemId || t.supplyHold?.itemId === opts.holdItemId) && inQueue(t))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, opts.limit ?? 100)
      .map(clone);
  }

  async transition(a: TransitionArgs) {
    const t = this.tickets.get(a.ticketId);
    if (!t) return undefined;
    if (!a.from.includes(t.status)) return undefined;
    if (a.expectedVersion !== undefined && t.version !== a.expectedVersion) return undefined;
    for (const v of a.claimVolunteers ?? []) {
      const vol = this.volunteers.get(v);
      if (!vol || (vol.activeTicketId && vol.activeTicketId !== a.ticketId)) return undefined;
    }
    // All conditions passed: apply atomically.
    for (const v of a.claimVolunteers ?? []) this.volunteers.get(v)!.activeTicketId = a.ticketId;
    for (const v of a.releaseVolunteers ?? []) {
      const vol = this.volunteers.get(v);
      if (vol && vol.activeTicketId === a.ticketId) delete vol.activeTicketId;
    }
    const from = t.status;
    Object.assign(t, clone(a.set ?? {}));
    for (const k of a.remove ?? []) delete (t as unknown as Record<string, unknown>)[k];
    if (TERMINAL_STATES.has(a.to)) delete t.openZone;
    t.status = a.to;
    t.version += 1;
    t.updatedAt = a.nowMs;
    this.events.push({ ...a.event, ticketId: a.ticketId, fromState: from, toState: a.to, timestamp: a.nowMs });
    return clone(t);
  }

  async updateIfVersion(
    ticketId: string,
    expectedVersion: number,
    set: Partial<Ticket>,
    nowMs: number,
    remove: (keyof Ticket)[] = [],
  ) {
    const t = this.tickets.get(ticketId);
    if (!t || t.version !== expectedVersion) return undefined;
    Object.assign(t, clone(set));
    for (const k of remove) delete (t as unknown as Record<string, unknown>)[k];
    t.version += 1;
    t.updatedAt = nowMs;
    return clone(t);
  }

  async setTeamPosition(ticketId: string, volunteerId: string, lat: number, lng: number, nowMs: number, minGapMs: number) {
    const t = this.tickets.get(ticketId);
    if (!t || !t.team?.includes(volunteerId) || !ON_RUN_STATES.includes(t.status)) return false;
    if (t.teamPosition && t.teamPosition.at > nowMs - minGapMs) return false;
    t.teamPosition = { lat, lng, at: nowMs, by: volunteerId };
    return true;
  }

  async listSupplyInZones(zones: string[], opts: { dispatchableAt?: number } = {}) {
    const set = new Set(zones);
    const now = opts.dispatchableAt;
    return [...this.supply.values()]
      .filter((i) => set.has(i.zone))
      .filter((i) => now === undefined || (i.available > 0 && i.active !== false && (i.safeUntil === undefined || i.safeUntil > now)))
      .map(clone);
  }

  async getSupply(itemId: string) {
    const i = this.supply.get(itemId);
    return i && clone(i);
  }

  async setSupplyStock(itemId: string, available: number, active: boolean, nowMs: number) {
    const i = this.supply.get(itemId);
    if (!i) return false;
    Object.assign(i, { available, active, lastConfirmed: nowMs });
    return true;
  }

  async holdSupply(itemId: string, ticketId: string, quantity: number, expiresAt: number) {
    const item = this.supply.get(itemId);
    if (!item || this.holds.has(ticketId) || item.available < quantity) return false;
    item.available -= quantity;
    this.holds.set(ticketId, { itemId, quantity, expiresAt });
    return true;
  }

  async releaseHold(ticketId: string) {
    const h = this.holds.get(ticketId);
    if (!h) return false;
    this.holds.delete(ticketId);
    const item = this.supply.get(h.itemId);
    if (item) item.available += h.quantity;
    return true;
  }

  async consumeHold(ticketId: string) {
    return this.holds.delete(ticketId);
  }

  async extendHold(ticketId: string, expiresAt: number) {
    const h = this.holds.get(ticketId);
    if (!h) return false;
    h.expiresAt = expiresAt;
    return true;
  }

  async listExpiredHolds(nowMs: number) {
    return [...this.holds.entries()]
      .filter(([, h]) => h.expiresAt <= nowMs)
      .map(([ticketId, h]) => ({ ticketId, itemId: h.itemId }));
  }

  async getVolunteer(id: string) {
    const v = this.volunteers.get(id);
    return v && clone(v);
  }

  async registerVolunteer(v: Volunteer) {
    const existing = this.volunteers.get(v.volunteerId);
    if (existing) return clone(existing);
    this.volunteers.set(v.volunteerId, clone(v));
    return clone(v);
  }

  async listVolunteers() {
    return [...this.volunteers.values()].map(clone);
  }

  async listAvailableVolunteersInZones(zones: string[], opts: { verifiedOnly: boolean; seenSince: number }) {
    const z = new Set(zones);
    return [...this.volunteers.values()]
      .filter((v) => v.areaZone && z.has(v.areaZone) && (v.areaSeenAt ?? 0) >= opts.seenSince)
      .filter((v) => v.approved && !v.activeTicketId && (!opts.verifiedOnly || v.verified))
      .map(clone);
  }

  invites = new Map<string, { inviterId: string; expiresAt: number }>();

  async createBuddyInvite(inviterId: string, codeHash: string, nowMs: number, expiresAt: number) {
    const existing = this.invites.get(codeHash);
    if (existing && existing.expiresAt >= nowMs) return false;
    this.invites.set(codeHash, { inviterId, expiresAt });
    return true;
  }

  async getBuddyInvite(codeHash: string) {
    const i = this.invites.get(codeHash);
    return i && clone(i);
  }

  async pairVolunteers(codeHash: string, inviterId: string, joinerId: string, nowMs: number) {
    const inv = this.invites.get(codeHash);
    const a = this.volunteers.get(inviterId);
    const b = this.volunteers.get(joinerId);
    const free = (v?: Volunteer) => !!v && v.approved && !v.buddyId && !v.activeTicketId;
    if (!inv || inv.inviterId !== inviterId || inv.expiresAt <= nowMs || inviterId === joinerId || !free(a) || !free(b)) return false;
    this.invites.delete(codeHash);
    a!.buddyId = joinerId;
    b!.buddyId = inviterId;
    b!.buddyJoinFails = 0;
    return true;
  }

  async unpairVolunteers(x: string, y: string) {
    const a = this.volunteers.get(x);
    const b = this.volunteers.get(y);
    if (!a || !b || a.buddyId !== y || b.buddyId !== x || a.activeTicketId || b.activeTicketId) return false;
    delete a.buddyId;
    delete b.buddyId;
    return true;
  }

  async countBuddyJoinFailure(volunteerId: string, max: number) {
    const v = this.volunteers.get(volunteerId);
    if (!v || (v.buddyJoinFails ?? 0) >= max) return false;
    v.buddyJoinFails = (v.buddyJoinFails ?? 0) + 1;
    return true;
  }

  async setVolunteerArea(volunteerId: string, cell: string, zone: string, atMs: number) {
    const v = this.volunteers.get(volunteerId);
    if (v) Object.assign(v, { areaCell: cell, areaZone: zone, areaSeenAt: atMs });
  }

  async setVolunteerApproval(id: string, approved: boolean, verified: boolean, kind: Volunteer['kind'], vehicleType: VehicleType) {
    const v = this.volunteers.get(id);
    if (!v || (v.kind === 'donor') !== (kind === 'donor')) return false;
    Object.assign(v, { approved, verified, kind, vehicleType });
    return true;
  }

  async listEvents(ticketId: string) {
    return this.events.filter((e) => e.ticketId === ticketId).map(clone);
  }

  async getChat(senderHash: string) {
    const c = this.chats.get(senderHash);
    return c && clone(c);
  }

  async putChat(s: ChatSession, expectedVersion: number | undefined) {
    if (this.chats.get(s.senderHash)?.version !== expectedVersion) return false;
    this.chats.set(s.senderHash, clone({ ...s, version: (expectedVersion ?? 0) + 1 }));
    return true;
  }

  async findDonorsByPhoneHash(phoneHash: string) {
    return [...this.volunteers.values()].filter((v) => v.phoneHash === phoneHash).map(clone);
  }

  async setDonorPhone(id: string, phoneHash: string) {
    const v = this.volunteers.get(id);
    if (!v || v.kind !== 'donor' || (v.phoneHash !== undefined && v.phoneHash !== phoneHash)) return false;
    v.phoneHash = phoneHash;
    return true;
  }
}
