import type { FoodDetails, VehicleType } from '../lib/food.js';
import type { Confidence } from '../lib/freshness.js';
import type { StoredCode } from '../lib/handoffCode.js';
import type { SupplyItem, SupplyType } from '../lib/match.js';
import type { TicketState } from '../lib/states.js';
import type { RouteRanker } from '../lib/routes.js';
import type { SupplyPolicy } from '../lib/supplyPolicy.js';
import type { CleanTriage, ReportTaps } from '../lib/triage.js';
import type { VoiceDraft } from '../lib/voice.js';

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
  /** The reporter's answers, as given (validated at intake). */
  taps?: ReportTaps;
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
  /** The team's last position on a run, from the volunteer's phone. Coordinators only; scrubbed at close. */
  teamPosition?: { lat: number; lng: number; at: number; by: string };
  /** Wave dispatch: the last wave sent, and who has been pinged (never shown to volunteers). */
  wave?: number;
  notifiedIds?: string[];
  nightRun?: boolean;
  taskToken?: string;
  handoff?: StoredCode;
  handoffCodesIssued?: number;
  dropoffPhotoKey?: string;
  closeReason?: string;
  /** Count of workflow starts, used to name executions uniquely on requeue. */
  dispatchAttempt: number;
  /**
   * Food run (a donor's listing): pickup at lat/lng, delivery to a meal point. Absent on
   * citizen reports. Expires at food.safeUntil instead of the report freshness clock.
   */
  food?: FoodDetails;
  /** Food runs only: the donor (Cognito sub). Partition key of the sparse `byDonor` index. */
  donorId?: string;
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
  /** 'donor' records are caterers who list food; they never see or take runs. */
  kind: 'volunteer' | 'partner_vehicle' | 'donor';
  /** Set by a coordinator at approval. CAR or VAN is needed for bulk vessels. */
  vehicleType?: VehicleType;
  activeTicketId?: string;
  fakeSeed?: boolean;
  /**
   * Rough area for wave dispatch: the geohash-5 cell (~4.9 km) the phone sends with each inbox
   * load, its geohash-4 zone (partition key of the Volunteers `byArea` index) and when it was
   * last seen. Never an exact position.
   */
  areaCell?: string;
  areaZone?: string;
  areaSeenAt?: number;
  /** Buddy team: the paired partner. A pair accepts as one unit with one atomic write. */
  buddyId?: string;
  /** Wrong pairing codes entered in a row (locked at MAX_BUDDY_JOIN_FAILS). */
  buddyJoinFails?: number;
  /** Donors only: keyed hash of their WhatsApp number (sparse `byPhone` index). Never the number. */
  phoneHash?: string;
}

/**
 * One WhatsApp sender's conversation (Tickets table, CHAT#<senderHash>, expires after a day).
 * Holds the draft until both parts arrive. Never holds the phone number itself.
 */
export interface ChatSession {
  senderHash: string;
  version: number;
  role: 'citizen' | 'donor';
  donorId?: string;
  greeted: boolean;
  /** Rate limit: messages in the current hour window. */
  windowStart: number;
  msgCount: number;
  /** Last message ids handled: SNS delivers at least once. */
  seen: string[];
  /** Report or listing id for the next submission (names the photo key). */
  draftId: string;
  photo: boolean;
  lat?: number;
  lng?: number;
  pinName?: string;
  childConcern?: boolean;
  /** Donors: what the voice note said, and the saved pickup point it matched. */
  voice?: VoiceDraft & { pickupName?: string; pickupLat?: number; pickupLng?: number };
  lastTicketId?: string;
  /** Donors: a booking waiting for its tray photo (the photo marks it ready). */
  bookedId?: string;
  updatedAt: number;
}

export interface TicketEvent {
  ticketId: string;
  timestamp: number;
  actorRole: 'reporter' | 'system' | 'volunteer' | 'coordinator' | 'caretaker' | 'donor';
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
  /** queue: 'P0' only tickets queued P0; 'P2' everything else. Filtered before the limit applies. */
  listByStatus(statuses: TicketState[], opts?: { limit?: number; holdItemId?: string; queue?: 'P0' | 'P2' }): Promise<Ticket[]>;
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
  /** One supply item (sharded stock summed), or undefined. */
  getSupply(itemId: string): Promise<SupplyItem | undefined>;
  /**
   * A team member's position while on a run. No version bump (it is not a status change, and must
   * never make a state change fail). False when not on the team, not on a run, or sent within minGapMs.
   */
  setTeamPosition(ticketId: string, volunteerId: string, lat: number, lng: number, nowMs: number, minGapMs: number): Promise<boolean>;
  /**
   * A caretaker's or coordinator's count: set free stock (spread over shards in one transaction) and
   * mark it confirmed now. Runs already holding stock keep their hold. False if the item does not exist.
   */
  setSupplyStock(itemId: string, available: number, active: boolean, nowMs: number): Promise<boolean>;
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
  /**
   * Approved volunteers not on a run whose rough area is in one of these geohash-4 zones and was
   * seen since `seenSince` (verified only, if asked): the people a wave may wake.
   */
  listAvailableVolunteersInZones(zones: string[], opts: { verifiedOnly: boolean; seenSince: number }): Promise<Volunteer[]>;
  /** Buddy pairing. Invites are keyed by the hashed code and expire; false if that hash is in use. */
  createBuddyInvite(inviterId: string, codeHash: string, nowMs: number, expiresAt: number): Promise<boolean>;
  getBuddyInvite(codeHash: string): Promise<{ inviterId: string; expiresAt: number } | undefined>;
  /** One transaction: use up the invite and pair both, only if both are approved, unpaired and not on a run. */
  pairVolunteers(codeHash: string, inviterId: string, joinerId: string, nowMs: number): Promise<boolean>;
  /** Unpair both, only if they are paired with each other and neither is on a run. */
  unpairVolunteers(a: string, b: string): Promise<boolean>;
  /** Count a wrong code. False when the volunteer is already locked out. */
  countBuddyJoinFailure(volunteerId: string, max: number): Promise<boolean>;
  /** Record a volunteer's rough area (geohash-5 cell and its geohash-4 zone). */
  setVolunteerArea(volunteerId: string, cell: string, zone: string, atMs: number): Promise<void>;
  /** A donor stays a donor (condition on the write): approval never turns one into a volunteer. */
  setVolunteerApproval(volunteerId: string, approved: boolean, verified: boolean, kind: Volunteer['kind'], vehicleType: VehicleType): Promise<boolean>;
  /** A donor's own listings, newest first, from the sparse `byDonor` index. */
  listDonorListings(donorId: string, limit: number): Promise<Ticket[]>;
  /** Create a food run ticket (never deduped: each listing is its own run). */
  createFoodRun(ticket: Ticket, event: TicketEvent): Promise<boolean>;

  listEvents(ticketId: string): Promise<TicketEvent[]>;

  getChat(senderHash: string): Promise<ChatSession | undefined>;
  /** Conditional on the version read (absent: must not exist yet). Bumps version. False on a race. */
  putChat(s: ChatSession, expectedVersion: number | undefined): Promise<boolean>;
  /** Donors whose WhatsApp number hashes to this (`byPhone` index). */
  findDonorsByPhoneHash(phoneHash: string): Promise<Volunteer[]>;
  /** Set a donor's phone hash once. False if not a donor or a different number is already set. */
  setDonorPhone(volunteerId: string, phoneHash: string): Promise<boolean>;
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

/** WhatsApp through AWS End User Messaging Social. */
export interface Messenger {
  /** Free-form reply; only valid inside WhatsApp's 24-hour window after the user's message. */
  send(toE164: string, text: string): Promise<void>;
  /** Copy inbound media from Meta straight into our bucket. Returns its MIME type. */
  saveMedia(mediaId: string, key: string): Promise<string>;
}

export interface Transcriber {
  /** Transcribe a stored voice note (Hindi or Indian English). Returns the transcript JSON, or undefined on failure. */
  transcribe(mediaKey: string, jobName: string): Promise<unknown>;
}

export interface ListingModel {
  /** Returns raw model text for a voice-note transcript. Validation happens in code. */
  extract(transcript: string, pickupNames: string[]): Promise<string>;
}

export interface Workflow {
  start(ticketId: string, attempt: number, resume: boolean): Promise<void>;
  sendSuccess(taskToken: string, output: Record<string, unknown>): Promise<void>;
}

export interface Notifier {
  /** Wake-up ping only. Never contains location, images or task tokens. */
  notifyNewTicket(volunteerIds: string[], ticketId: string): Promise<void>;
  /**
   * Coordinator alert after an escalation. P0 (safeguarding: children, suspected trafficking)
   * and P2 (routine: no supply, no team, invalid triage) go to separate channels. Carries only
   * the ticket id and a reason code: no location, image, phone number or task token.
   */
  alertCoordinators(queue: 'P0' | 'P2', ticketId: string, reasonCode: string): Promise<void>;
}

/** One-off timers (EventBridge Scheduler on AWS). At-least-once: handlers must be idempotent. */
export type TimerPayload =
  | { kind: 'wave'; ticketId: string; wave: number }
  | { kind: 'no_movement'; ticketId: string; version: number }
  | { kind: 'booking_expiry'; ticketId: string };

export interface Timers {
  /** Idempotent: setting a name that exists already is not an error. */
  set(name: string, atMs: number, payload: TimerPayload): Promise<void>;
  /** Idempotent: clearing a name that does not exist is not an error. */
  clear(name: string): Promise<void>;
}

export interface Clock {
  now(): number;
}

export interface Deps {
  repo: Repo;
  images: ImageStore;
  detector: Detector;
  workflow: Workflow;
  notifier: Notifier;
  /** Cedar: which supply a ticket may be allocated (Verified Permissions on AWS). */
  policy: SupplyPolicy;
  /** Travel times for ranking (Amazon Location on AWS). */
  routes: RouteRanker;
  timers: Timers;
  messenger: Messenger;
  transcriber: Transcriber;
  listingModel: ListingModel;
  clock: Clock;
  config: {
    pepper: string;
    handoffCodeDigits: number;
    maxUploadBytes: number;
    acceptWaitMs: number;
    /** The web app's origin, for links in WhatsApp replies. Empty: no link. */
    webUrl: string;
  };
}
