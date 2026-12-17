import type { Confidence } from '../lib/freshness.js';
import type { StoredCode } from '../lib/handoffCode.js';
import type { SupplyItem, SupplyType } from '../lib/match.js';
import type { TicketState } from '../lib/states.js';
import type { CleanTriage } from '../lib/triage.js';

export interface SupplyHoldRef {
  itemId: string;
  type: SupplyType;
  name: string;
  quantity: number;
  lat: number;
  lng: number;
  needsReconfirm: boolean;
}

export interface Ticket {
  ticketId: string;
  status: TicketState;
  version: number;
  /** Exact coordinates. Truncated to geohash-6 centre on terminal state. */
  lat: number;
  lng: number;
  geohash7: string;
  geohash6: string;
  /**
   * Geohash-4 zone, present only while the ticket is open. Partition key of the sparse
   * `byOpenZone` index (sort key geohash7), so closed tickets never cost a read on a geo query.
   * The repo removes it on every terminal transition.
   */
  openZone?: string;
  rawImageKey?: string;
  blurredImageKey?: string;
  blurDetections?: number;
  triage?: CleanTriage;
  urgency?: 1 | 2 | 3;
  baseConfidence: Confidence;
  capturedAt: number;
  lastConfirmedAt: number;
  createdAt: number;
  updatedAt: number;
  reportCount: number;
  priority: number;
  reporterFlaggedChild: boolean;
  /** Set when the ticket must never go to volunteer dispatch (children, trafficking). */
  safeguarding: boolean;
  queue?: 'P0' | 'P2';
  escalationReason?: string;
  supplyHold?: SupplyHoldRef;
  firstAcceptorId?: string;
  team?: string[];
  nightRun?: boolean;
  taskToken?: string;
  handoff?: StoredCode;
  handoffCodesIssued?: number;
  dropoffPhotoKey?: string;
  closeReason?: string;
  /** Count of workflow starts, used to name executions uniquely on requeue. */
  dispatchAttempt: number;
}

export interface ReportRecord {
  reportId: string;
  ticketId: string;
  statusTokenHash: string;
  createdAt: number;
}

export interface Volunteer {
  volunteerId: string;
  displayName: string;
  approved: boolean;
  verified: boolean;
  kind: 'volunteer' | 'partner_vehicle';
  activeTicketId?: string;
  fakeSeed?: boolean;
}

export interface TicketEvent {
  ticketId: string;
  timestamp: number;
  actorRole: 'reporter' | 'system' | 'volunteer' | 'coordinator' | 'caretaker';
  actorPseudoId: string;
  fromState: TicketState | 'none';
  toState: TicketState;
  reasonCode: string;
}

export interface TransitionArgs {
  ticketId: string;
  from: TicketState[];
  expectedVersion?: number;
  to: TicketState;
  set?: Partial<Omit<Ticket, 'ticketId' | 'status' | 'version'>>;
  remove?: (keyof Ticket)[];
  event: Omit<TicketEvent, 'ticketId' | 'fromState' | 'toState' | 'timestamp'>;
  /** Volunteer active-ticket claims done atomically with the transition. */
  claimVolunteers?: string[];
  releaseVolunteers?: string[];
  nowMs: number;
}

export type CreateResult = { kind: 'created'; ticket: Ticket } | { kind: 'locked' };

/**
 * Persistence. Every method that changes ticket status writes an Events row in the
 * same atomic operation. All claims are conditional writes: never read-check-write.
 */
export interface Repo {
  getReport(reportId: string): Promise<ReportRecord | undefined>;
  /** Conditional put; false if the reportId already exists. */
  putReportIfAbsent(r: ReportRecord): Promise<boolean>;

  findOpenTicketsInCells(cells: string[]): Promise<Ticket[]>;
  /** Acquire lock items for every cell (conditional on expiry) and create the ticket in one transaction. */
  createTicketWithLocks(ticket: Ticket, cells: string[], lockMs: number, event: TicketEvent): Promise<CreateResult>;
  /**
   * Duplicate report: bump count and priority, reset the freshness clock. Conditional on the ticket being open.
   * flagChild marks the ticket for safeguarding (it then never goes to volunteer dispatch).
   */
  confirmDuplicate(ticketId: string, confirmedAtMs: number, nowMs: number, flagChild: boolean): Promise<boolean>;

  getTicket(ticketId: string): Promise<Ticket | undefined>;
  /**
   * Open tickets whose geohash7 starts with one of `cells` (geohash prefixes, precision 4 to 7),
   * optionally only in `statuses`. One index partition per cell, never a table scan.
   */
  listOpenInCells(cells: string[], statuses?: TicketState[]): Promise<Ticket[]>;
  /** Newest first, at most `limit` (default 100), optionally only runs held at one supply item. */
  listByStatus(statuses: TicketState[], opts?: { limit?: number; holdItemId?: string }): Promise<Ticket[]>;
  /** Conditional transition. Returns the updated ticket, or undefined if the condition failed. */
  transition(args: TransitionArgs): Promise<Ticket | undefined>;
  /** Conditional field update without a status change (for example handoff attempts). */
  updateIfVersion(
    ticketId: string,
    expectedVersion: number,
    set: Partial<Ticket>,
    nowMs: number,
    remove?: (keyof Ticket)[],
  ): Promise<Ticket | undefined>;

  /** Supply items in these geohash-4 zones. With `dispatchableAt`, only active, in-stock, still-safe items. */
  listSupplyInZones(zones: string[], opts?: { dispatchableAt?: number }): Promise<SupplyItem[]>;
  /** Decrement available by quantity (condition available >= quantity) and create the hold record. Idempotent per ticket. */
  holdSupply(itemId: string, ticketId: string, quantity: number, expiresAt: number): Promise<boolean>;
  /** Return held quantity to stock. Idempotent: no-op if there is no hold. */
  releaseHold(ticketId: string): Promise<boolean>;
  /** Hold used (person reached the shelter): delete hold without returning stock. */
  consumeHold(ticketId: string): Promise<boolean>;
  extendHold(ticketId: string, expiresAt: number): Promise<boolean>;
  listExpiredHolds(nowMs: number): Promise<{ ticketId: string; itemId: string }[]>;

  getVolunteer(volunteerId: string): Promise<Volunteer | undefined>;
  registerVolunteer(v: Volunteer): Promise<Volunteer>;
  listVolunteers(): Promise<Volunteer[]>;
  /** Approved volunteers not on a run (verified only, if asked): the people to wake for a new ticket. */
  listAvailableVolunteers(verifiedOnly: boolean): Promise<Volunteer[]>;
  setVolunteerApproval(volunteerId: string, approved: boolean, verified: boolean, kind: Volunteer['kind']): Promise<boolean>;

  listEvents(ticketId: string): Promise<TicketEvent[]>;
}

export interface Box {
  /** Relative coordinates 0..1, as Rekognition returns them. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Detector {
  detect(image: Uint8Array): Promise<{ faces: Box[]; people: Box[] }>;
}

export interface ImageStore {
  get(key: string): Promise<Uint8Array>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  presignUpload(key: string, maxBytes: number): Promise<{ url: string; fields: Record<string, string> }>;
  presignView(key: string): Promise<string>;
}

export interface TriageModel {
  /** Returns raw model text. Validation happens in code. */
  extract(blurredJpeg: Uint8Array): Promise<string>;
}

export interface Workflow {
  start(ticketId: string, attempt: number, resume: boolean): Promise<void>;
  sendSuccess(taskToken: string, output: Record<string, unknown>): Promise<void>;
}

export interface Notifier {
  /** Wake-up ping only. Never contains location, images or task tokens. */
  notifyNewTicket(volunteerIds: string[], ticketId: string): Promise<void>;
}

export interface Clock {
  now(): number;
}

export interface Deps {
  repo: Repo;
  images: ImageStore;
  detector: Detector;
  triageModel: TriageModel;
  workflow: Workflow;
  notifier: Notifier;
  clock: Clock;
  config: {
    pepper: string;
    handoffCodeDigits: number;
    maxUploadBytes: number;
    acceptWaitMs: number;
  };
}
