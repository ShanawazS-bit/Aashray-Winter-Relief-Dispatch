import { API_URL } from './config';
import { compressImageToJpeg } from './image';
import { encodeGeohash5 } from './near';

export { compressImageToJpeg, encodeGeohash5 };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export async function api<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown, opts: { auth?: boolean; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  // Auth (Amplify) loads only for staff calls, so the citizen report page stays small.
  if (opts.auth !== false) Object.assign(headers, await (await import('./auth')).authHeaders());
  const res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string })?.error ?? `HTTP_${res.status}`);
  return data as T;
}

/** Upload to an S3 presigned POST (or the dev server stand-in). Fields first, file last. */
export async function presignedPost(upload: { url: string; fields: Record<string, string> }, file: Blob) {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', file, 'photo.jpg');
  const res = await fetch(upload.url, { method: 'POST', body: form });
  if (!res.ok) throw new ApiError(res.status, 'UPLOAD_FAILED');
}

/** Appends all presigned POST `upload.fields` strictly BEFORE `file` and uploads the JPEG blob. */
export async function uploadPresignedJpeg(upload: PresignedPostUpload, blob: Blob): Promise<void> {
  return presignedPost(upload, blob);
}

// ---- Exact API_CONTRACT.md Enums & Types ----

export type Group = 'volunteer' | 'coordinator' | 'caretaker' | 'donor';

export type TicketState =
  | 'booked'
  | 'received'
  | 'triaged'
  | 'matching'
  | 'stale'
  | 'escalated'
  | 'pending_second_accept'
  | 'assigned'
  | 'en_route'
  | 'awaiting_handoff'
  | 'helped'
  | 'declined'
  | 'not_found'
  | 'closed_by_coordinator';

export type ReporterState = 'Received' | 'Assigned' | 'Resolved';
export type Confidence = 'high' | 'medium' | 'low';
export type VolunteerKind = 'volunteer' | 'partner_vehicle' | 'donor';
export type VehicleType = 'NONE' | 'BIKE' | 'SCOOTER' | 'CAR' | 'VAN';
export type Packaging = 'INDIVIDUAL_PACKS' | 'BULK_VESSELS';
export type SupplyType = 'shelter_bed' | 'blanket_bundle' | 'meal_point';
export type QueueType = 'P0' | 'P2';
export type ActorRole = 'reporter' | 'system' | 'volunteer' | 'coordinator' | 'caretaker' | 'donor';

export type CoordinatorCloseReason =
  | 'HELPED_CONFIRMED_BY_PHONE'
  | 'DECLINED'
  | 'NOT_FOUND'
  | 'DUPLICATE'
  | 'FALSE_REPORT'
  | 'HANDED_TO_AUTHORITIES'
  | 'OTHER';

export type VolunteerOutcome = 'helped' | 'declined' | 'not_found';
export type VolunteerProgressState = 'en_route' | 'awaiting_handoff';

export interface PresignedPostUpload {
  url: string;
  fields: Record<string, string>;
}

export interface Helpline {
  name: string;
  number: string;
}

export interface CleanTriage {
  headcount: number;
  observations: {
    appearsUnresponsive: boolean;
    visibleInjury: boolean;
    noWarmCoverings: boolean;
    elderlyPresent: boolean;
    possibleMinor: boolean;
    traffickingIndicators: boolean;
    wetClothes?: boolean;
  };
  landmarks: string[];
  imageUsable: boolean;
}

export interface ReportTaps {
  peopleCount: number;
  elderly: boolean;
  noCover: boolean;
  wetClothes: boolean;
  unresponsive: boolean;
  landmark?: string;
}

export interface SupplyHoldRef {
  itemId: string;
  type: SupplyType;
  name: string;
  quantity: number;
  lat: number;
  lng: number;
  needsReconfirm: boolean;
}

export interface FoodDetails {
  packaging: Packaging;
  portions: number;
  /** When the food is (or will be) ready; the pickup window runs from here. */
  readyAt: number;
  safeUntil: number;
  pickupName: string;
  donorId: string;
}

export interface TicketEvent {
  ticketId: string;
  timestamp: number;
  actorRole: ActorRole;
  actorPseudoId: string;
  fromState: TicketState | 'none';
  toState: TicketState;
  reasonCode: string;
}

export interface TicketPreview {
  ticketId: string;
  status: TicketState;
  area: string;
  headcount: number | null;
  urgency: 1 | 2 | 3 | null;
  confidence: Confidence;
  ageMinutes: number;
  supplyType: SupplyType | null;
  destinationName: string | null;
  night: boolean;
  waitingForSecond: boolean;
  iAmFirstAcceptor: boolean;
  food: {
    packaging: Packaging;
    portions: number;
    vehicleRequired: boolean;
    minutesLeft: number;
  } | null;
  distanceKm?: number;
}

export interface VolunteerTicketDetail extends TicketPreview {
  assignedToMe: boolean;
  lat?: number;
  lng?: number;
  pickupName?: string | null;
  landmarks?: string[];
  teamSize?: number;
  destination?: {
    name: string;
    type: SupplyType;
    lat: number;
    lng: number;
    quantity: number;
  } | null;
  blurredImageUrl?: string | null;
  requiresHandoffCode?: boolean;
}

export interface CoordinatorTicketView {
  ticketId: string;
  status: TicketState;
  version: number;
  lat: number;
  lng: number;
  geohash7: string;
  geohash6: string;
  openZone?: string;
  blurredImageKey?: string;
  blurDetections?: number;
  triage?: CleanTriage;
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
  safeguarding: boolean;
  queue?: QueueType;
  escalationReason?: string;
  supplyHold?: SupplyHoldRef;
  firstAcceptorId?: string;
  team?: string[];
  /** The team's last phone position on a run (coordinators only). `at` shows how fresh it is. */
  teamPosition?: { lat: number; lng: number; at: number; by: string };
  wave?: number;
  notifiedIds?: string[];
  nightRun?: boolean;
  handoffCodesIssued?: number;
  dropoffPhotoKey?: string;
  closeReason?: string;
  dispatchAttempt: number;
  food?: FoodDetails;
  donorId?: string;
  confidence: Confidence;
  staleByClock: boolean;
  ageMinutes: number;
  handoffCodeIssued: boolean;
  helplines?: Helpline[];
}

export interface CoordinatorTicketDetail extends CoordinatorTicketView {
  blurredImageUrl: string | null;
  events: TicketEvent[];
}

/** A stock count as caretakers and coordinators edit it. No location. */
export interface StockItem {
  itemId: string;
  type: SupplyType;
  name: string;
  available: number;
  active?: boolean;
  lastConfirmed: number;
}

export interface SupplyItem {
  itemId: string;
  type: SupplyType;
  name: string;
  lat: number;
  lng: number;
  available: number;
  lastConfirmed: number;
  fakeSeed: true;
  zone: string;
  active?: boolean;
  safeUntil?: number;
  shards?: number;
  servesBulk?: boolean;
  place?: 'shelter' | 'hunger_spot';
  placeId?: string;
}

export interface VolunteerRecord {
  volunteerId: string;
  displayName: string;
  approved: boolean;
  verified: boolean;
  kind: VolunteerKind;
  vehicleType?: VehicleType;
  activeTicketId?: string;
  fakeSeed?: boolean;
  areaCell?: string;
  areaZone?: string;
  areaSeenAt?: number;
  buddyId?: string;
  buddyJoinFails?: number;
  phoneHash?: string;
}

export interface ConfigResponse {
  serverNow: number;
  emergencyNumber: string;
}

export interface PresignUploadResponse {
  upload: PresignedPostUpload;
  serverNow: number;
}

export interface SubmitReportRequest {
  reportId: string;
  statusToken: string;
  lat: number;
  lng: number;
  capturedAt?: number;
  childConcern?: boolean;
  taps?: ReportTaps;
}

export interface ReportStatusView {
  state: ReporterState;
  message: string;
  emergencyNumber: string;
}

export interface DonorRegisterResponse {
  approved: boolean;
  whatsapp: boolean;
}

export interface DonorMeResponse {
  registered: boolean;
  approved?: boolean;
  whatsapp?: boolean;
}

export interface CreateDonorListingRequest {
  listingId: string;
  packaging: Packaging;
  portions: number;
  /** Set to book ahead (15 min to 24 h): nothing is dispatched until the donor marks it ready. */
  readyAt?: number;
  pickupName: string;
  lat: number;
  lng: number;
}

export interface DonorListingItem {
  listingId: string;
  packaging?: Packaging;
  portions?: number;
  createdAt: number;
  state: ReporterState;
  readyAt: number | null;
  /** Booked ahead and not yet marked ready. */
  booked: boolean;
  /** Booked, and meal point space is held for it until its deadline. */
  mealPointHeld: boolean;
  /** Marked ready but its run has not started (normally for seconds): sending again is safe. */
  retryReady: boolean;
  deliveredAt: number | null;
  message: string;
}

export interface VolunteerRegisterResponse {
  approved: boolean;
  verified: boolean;
  kind: VolunteerKind;
}

export interface VolunteerMeResponse {
  registered: boolean;
  approved?: boolean;
  verified?: boolean;
  kind?: VolunteerKind;
  activeTicketId?: string | null;
  buddy?: { displayName: string; verified: boolean } | null;
}

export interface BuddyInviteResponse {
  code: string;
  expiresInMinutes: number;
}

export interface BuddyJoinResponse {
  paired: boolean;
  buddy: { displayName: string; verified: boolean } | null;
}

export interface DropoffUploadResponse {
  key: string;
  upload: PresignedPostUpload;
}

export interface CloseTicketRequest {
  outcome: VolunteerOutcome;
  photoKey?: string;
  code?: string;
}

export interface CaretakerIncomingItem {
  ticketId: string;
  ref: string;
  status: TicketState;
  people: number;
  food: { packaging: Packaging; portions: number } | null;
  codeIssued: boolean;
}

export interface CaretakerCodeResponse {
  code: string;
  expiresAt: number;
}

export interface CoordinatorRequeueRequest {
  headcount?: number;
  urgency?: 1 | 2 | 3;
}

export interface CoordinatorApproveRequest {
  approved?: boolean;
  verified?: boolean;
  kind?: 'volunteer' | 'partner_vehicle';
  vehicleType?: VehicleType;
}

export interface CoordinatorApproveResponse {
  volunteerId: string;
  approved: boolean;
  verified: boolean;
  kind: VolunteerKind;
  vehicleType: VehicleType;
}

// ---- Typed Endpoint Client Functions ----

export const getConfig = () => api<ConfigResponse>('GET', '/config', undefined, { auth: false });

export const requestReportUpload = (reportId: string) =>
  api<PresignUploadResponse>('POST', '/reports/upload', { reportId }, { auth: false });

export const submitReport = (body: SubmitReportRequest) =>
  api<{ reportId: string }>('POST', '/reports', body, { auth: false });

/** The reporter withdraws their own report, before any volunteer accepts. */
export const cancelReport = (reportId: string, statusToken: string) =>
  api<ReportStatusView>('POST', `/reports/${reportId}/cancel`, undefined, { auth: false, headers: { 'x-status-token': statusToken } });

export const getReportStatus = (reportId: string, statusToken: string) =>
  api<ReportStatusView>('GET', `/reports/${reportId}/status`, undefined, { auth: false, headers: { 'x-status-token': statusToken } });

export const registerDonor = (whatsapp?: string) =>
  api<DonorRegisterResponse>('POST', '/donor/register', whatsapp === undefined ? {} : { whatsapp });

export const getDonorMe = () => api<DonorMeResponse>('GET', '/donor/me');

export const requestDonorListingUpload = (listingId: string) =>
  api<PresignUploadResponse>('POST', '/donor/listings/upload', { listingId });

export const createDonorListing = (body: CreateDonorListingRequest) =>
  api<{ listingId: string; readyAt?: number; nightPickup?: boolean; mealPointHeld?: boolean }>('POST', '/donor/listings', body);

/** Booked listing: the tray photo is uploaded first, then this sends it out. Safe to repeat. */
export const markDonorListingReady = (listingId: string) => api<{ listingId: string }>('POST', `/donor/listings/${listingId}/ready`);

export const listDonorListings = () => api<DonorListingItem[]>('GET', '/donor/listings');

export const registerVolunteer = () => api<VolunteerRegisterResponse>('POST', '/volunteer/register');

export const getVolunteerMe = () => api<VolunteerMeResponse>('GET', '/volunteer/me');

export const createBuddyInvite = () => api<BuddyInviteResponse>('POST', '/volunteer/buddy/invite');

export const joinBuddy = (code: string) => api<BuddyJoinResponse>('POST', '/volunteer/buddy/join', { code });

export const leaveBuddy = () => api<{ paired: boolean }>('POST', '/volunteer/buddy/leave');

export const listVolunteerTickets = (nearGeohash5: string) =>
  api<TicketPreview[]>('GET', `/volunteer/tickets?near=${encodeURIComponent(nearGeohash5)}`);

export const getVolunteerTicket = (ticketId: string) =>
  api<VolunteerTicketDetail>('GET', `/volunteer/tickets/${ticketId}`);

export const acceptVolunteerTicket = (ticketId: string) =>
  api<{ status: 'pending_second_accept' | 'assigned' }>('POST', `/volunteer/tickets/${ticketId}/accept`);

export const withdrawVolunteerTicket = (ticketId: string) =>
  api<{ status: 'matching' | 'released' }>('POST', `/volunteer/tickets/${ticketId}/withdraw`);

export const progressVolunteerTicket = (ticketId: string, to: VolunteerProgressState) =>
  api<{ status: VolunteerProgressState }>('POST', `/volunteer/tickets/${ticketId}/progress`, { to });

/** On a run only; the server keeps one fix at most every 10 s and deletes it when the run closes. */
export const reportVolunteerPosition = (ticketId: string, lat: number, lng: number) =>
  api<{ saved: boolean }>('POST', `/volunteer/tickets/${ticketId}/position`, { lat, lng });

export const requestDropoffUpload = (ticketId: string) =>
  api<DropoffUploadResponse>('POST', `/volunteer/tickets/${ticketId}/dropoff-upload`);

export const closeVolunteerTicket = (ticketId: string, body: CloseTicketRequest) =>
  api<{ status: VolunteerOutcome }>('POST', `/volunteer/tickets/${ticketId}/close`, body);

export const listCaretakerIncoming = () => api<CaretakerIncomingItem[]>('GET', '/caretaker/incoming');

export const issueCaretakerCode = (ticketId: string) =>
  api<CaretakerCodeResponse>('POST', `/caretaker/tickets/${ticketId}/code`);

export const getCaretakerStock = () => api<StockItem[]>('GET', '/caretaker/stock');

/** Free beds or meal point portions now, and open or closed tonight. Runs already holding stock keep it. */
export const setCaretakerStock = (itemId: string, available: number, active: boolean) =>
  api<StockItem>('POST', '/caretaker/stock', { itemId, available, active });

export const setCoordinatorStock = (itemId: string, available: number, active: boolean) =>
  api<StockItem>('POST', `/coordinator/supply/${encodeURIComponent(itemId)}/stock`, { available, active });

export const listCoordinatorTickets = (bbox: string) =>
  api<CoordinatorTicketView[]>('GET', `/coordinator/tickets?bbox=${encodeURIComponent(bbox)}`);

export const listCoordinatorQueue = (queue?: QueueType) =>
  api<CoordinatorTicketView[]>('GET', queue ? `/coordinator/queue?queue=${queue}` : '/coordinator/queue');

export const getCoordinatorTicket = (ticketId: string) =>
  api<CoordinatorTicketDetail>('GET', `/coordinator/tickets/${ticketId}`);

export const closeCoordinatorTicket = (ticketId: string, reason: CoordinatorCloseReason) =>
  api<{ status: 'declined' | 'not_found' | 'closed_by_coordinator' }>('POST', `/coordinator/tickets/${ticketId}/close`, { reason });

export const requeueCoordinatorTicket = (ticketId: string, body: CoordinatorRequeueRequest = {}) =>
  api<{ status: 'triaged' }>('POST', `/coordinator/tickets/${ticketId}/requeue`, body);

export const listCoordinatorVolunteers = () => api<VolunteerRecord[]>('GET', '/coordinator/volunteers');

export const approveCoordinatorVolunteer = (volunteerId: string, body: CoordinatorApproveRequest) =>
  api<CoordinatorApproveResponse>('POST', `/coordinator/volunteers/${volunteerId}/approve`, body);

export const listCoordinatorSupply = (bbox: string) =>
  api<SupplyItem[]>('GET', `/coordinator/supply?bbox=${encodeURIComponent(bbox)}`);

// ---- Citizen Report Status Token Store (localStorage) ----

export interface CitizenReportEntry {
  reportId: string;
  statusToken: string;
  createdAt: number;
}

const CITIZEN_REPORTS_KEY = 'wrd.myReports';

export function getCitizenReports(): CitizenReportEntry[] {
  try {
    return JSON.parse(localStorage.getItem(CITIZEN_REPORTS_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function saveCitizenReport(entry: CitizenReportEntry): void {
  const next = [entry, ...getCitizenReports().filter((r) => r.reportId !== entry.reportId)].slice(0, 20);
  try {
    localStorage.setItem(CITIZEN_REPORTS_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota failures in private browsing */
  }
}

export function findCitizenReport(reportId: string): CitizenReportEntry | undefined {
  return getCitizenReports().find((r) => r.reportId === reportId);
}

/** Human-readable messages for API error codes. */
export const ERRORS: Record<string, string> = {
  INVALID_PHONE: 'Enter an Indian mobile number as +91 followed by 10 digits.',
  PHONE_ALREADY_SET: 'A different WhatsApp number is already linked. Ask a coordinator to change it.',
  INVALID_READY_AT: 'Pick a ready time between 15 minutes and 24 hours from now.',
  NOT_BOOKED: 'This booking is already closed.',
  INVALID_STOCK: 'Enter a whole number from 0 to 990.',
  NOT_CANCELLABLE: 'A volunteer has already accepted this report, so it can no longer be cancelled here. In an emergency call 112.',
  OTHERS_REPORTED: 'Other people reported this too, so it stays open. A coordinator will check it.',
  SAFEGUARDING_NOT_CANCELLABLE: 'This report is with a coordinator and cannot be cancelled here. For a child in danger call 1098 or 112.',
  NOT_YOUR_PLACE: 'You can only update your own shelter or meal point.',
  INVALID_LISTING: 'Please fill in every field.',
  VEHICLE_REQUIRED: 'Bulk vessels need a car or van. A coordinator records your vehicle.',
  NOT_APPROVED: 'A coordinator needs to approve your account before you can see any tickets.',
  NOT_VERIFIED_FOR_NIGHT: 'Night runs (10 PM to 6 AM) need a verified volunteer.',
  SAME_VOLUNTEER: 'You already accepted. A second volunteer must accept before the run starts.',
  ALREADY_ON_A_RUN: 'You are already on a run. Finish or withdraw from it first.',
  NOT_ACCEPTING: 'This ticket is no longer open.',
  STALE: 'This report is too old to dispatch. It has gone to a coordinator.',
  NOT_DISPATCHABLE: 'This report needs a coordinator, not a volunteer run.',
  CONFLICT: 'Someone else changed this ticket at the same moment. Refresh and try again.',
  PHOTO_REQUIRED: 'Take the drop-off photo first.',
  CODE_WRONG: 'That code is not right. Ask the caretaker to check it.',
  CODE_EXPIRED: 'The code has expired. Ask the caretaker for a new one.',
  CODE_LOCKED: 'Too many wrong codes. Ask the caretaker for a new one, or a coordinator to close it.',
  CODE_USED: 'That code was already used.',
  CODE_NOT_ISSUED: 'The caretaker has not generated a code yet.',
  TOO_MANY_CODES: 'Too many codes for this ticket. Ask a coordinator to close it.',
  MANUAL_TRIAGE_REQUIRED: 'Enter headcount and urgency first.',
  NEAR_REQUIRED: 'Allow location to see requests near you.',
  BBOX_REQUIRED: 'Move the map to load tickets.',
  VIEWPORT_TOO_LARGE: 'Zoom in to load tickets for this area.',
  SAFEGUARDING_NOT_DISPATCHABLE: 'Safeguarding cases never go to volunteer dispatch. Use the helplines.',
  INVALID_REPORT_ID: 'Invalid report identifier. Refresh and try again.',
  INVALID_TOKEN: 'Invalid report tracking token.',
  INVALID_LOCATION: 'Location coordinates are invalid.',
  INVALID_TAPS: 'One or more observation fields are invalid.',
  REPORT_EXISTS: 'This report ID already exists.',
  BUSY_RETRY: 'Server is busy right now. Please try submitting again.',
  INVALID_LISTING_ID: 'Invalid listing identifier. Refresh and try again.',
  ALREADY_A_VOLUNTEER: 'This account is registered as a volunteer, not a donor.',
  LISTING_EXISTS: 'This food listing already exists.',
  INVALID_CODE: 'Enter a valid 6-digit code.',
  TOO_MANY_ATTEMPTS: 'Too many wrong pairing attempts. Pairing is locked.',
  ALREADY_PAIRED: 'You are already paired with a buddy.',
  NOT_PAIRED: 'You are not currently paired with a buddy.',
  CANNOT_PAIR: 'Cannot pair right now. Ensure both volunteers are approved and not on a run.',
  CANNOT_UNPAIR: 'Cannot unpair while either buddy is on an active run.',
  BUDDY_BUSY: 'Your buddy is currently on another run.',
  PAIR_NOT_VERIFIED: 'At night, both buddies must be verified.',
  PAIR_NEEDS_OPEN_TICKET: 'Paired teams can only accept open tickets.',
  INVALID_STATE: 'Invalid run progress state.',
  INVALID_OUTCOME: 'Select a valid outcome.',
  NO_SHELTER: 'No shelter is assigned to this caretaker account.',
  INVALID_QUEUE: 'Invalid queue filter.',
  INVALID_REASON: 'Select a valid close reason.',
  ALREADY_CLOSED: 'This ticket is already closed.',
  NOT_REQUEUEABLE: 'Only escalated or stale tickets can be re-queued.',
  INVALID_VEHICLE: 'Select a valid vehicle type.',
  TOO_LARGE: 'Request payload is too large.',
  INVALID_JSON: 'Invalid request format.',
  UNAUTHENTICATED: 'Please sign in to continue.',
  FORBIDDEN: 'You do not have permission for this action.',
  NOT_FOUND: 'Requested item was not found.',
};

export const errorText = (e: unknown) => (e instanceof ApiError ? (ERRORS[e.code] ?? `Error: ${e.code}`) : 'Network problem. Check your connection and try again.');
