# RaahatSetu Backend API Contract

Documented strictly from the implemented backend (`services/src/`, `infra/lib/dispatch-stack.ts`, and `web/src/lib/auth.ts`).

---

## 1. Overview & Base Setup

### Base URL & API Prefix
- **AWS API Gateway (`infra/lib/dispatch-stack.ts`):** Stage name is `v1` (`https://<api-id>.execute-api.<region>.amazonaws.com/v1`). Router patterns inside Lambda match relative to stage root (e.g., `/config`, `/reports`, `/volunteer/tickets`).
- **Local Dev Server (`services/src/local/server.ts`):** `http://localhost:8787` (configurable via `PORT`, default `8787`) with **no** `/v1` prefix (e.g., `http://localhost:8787/config`).
- **State-changing rule:** Every state-changing API operation is `POST`. No `GET` endpoint mutates state (`services/src/core/router.ts`).

### Authentication & Token Flow
- **Public endpoints (`public` group):** No authentication required.
  - `GET /reports/:id/status` authenticates via the `x-status-token` request header (compared via HMAC-SHA256 against the stored `statusTokenHash`).
- **Staff endpoints (`donor`, `volunteer`, `caretaker`, `coordinator` groups):**
  - **AWS (Cognito):** Protected by `apigw.CognitoUserPoolsAuthorizer`. Clients sign in against Cognito User Pool using `USER_SRP_AUTH` (`email` alias, password min length 10) and send the Cognito **ID token** JWT in the `Authorization` header (raw JWT token string, or `Bearer <jwt>` as supported by API Gateway Cognito authorizer; `web/src/lib/auth.ts` sends `{ authorization: idToken }`).
  - **Self sign-up:** Enabled on Cognito with `given_name` (required) and optional immutable `custom:signupRole` (`"donor"` or `"volunteer"`). `PostConfirmation` (`services/src/handlers/postConfirmation.ts`) assigns self-signups to Cognito group `donor` if `custom:signupRole === "donor"`, else `volunteer`. Both `volunteer` and `donor` users remain unapproved until a coordinator approves them via `POST /coordinator/volunteers/:id/approve`. `coordinator` and `caretaker` accounts are admin-provisioned; `caretaker` accounts carry admin-set `custom:shelterId`.
  - **Local Dev Server Only (`services/src/local/server.ts`):** Uses `x-dev-user` (string), `x-dev-role` (`"volunteer" | "coordinator" | "caretaker" | "donor"`), and optional `x-dev-shelter` (string) headers instead of Cognito.
- **Direct Media Uploads (S3 Presigned POST):** Endpoints returning `{ upload: { url, fields } }` issue an S3 presigned POST policy (`Content-Type: image/jpeg`, size `1..2097152` bytes, expires in `300` seconds). The client posts `multipart/form-data` directly to `upload.url` with all `upload.fields` first and `file` last.

### User Roles & Permission Levels
| Role / Group | Access Level | Additional Runtime Gates |
|---|---|---|
| `public` | Unauthenticated citizens | `x-status-token` required for status polling |
| `volunteer` | Self-signup / admin-created | `register` & `me` require Cognito group `volunteer`; all ticket/buddy endpoints require `approved === true` and `kind !== "donor"` in `Volunteers` table (`NOT_APPROVED` 403 otherwise). Night runs (22:00–06:00 IST) require `verified === true` (or `kind === "partner_vehicle"`). Bulk food runs require `vehicleType` of `"CAR"` or `"VAN"`. |
| `donor` | Self-signup / admin-created | `register` & `me` require Cognito group `donor`; listing endpoints require `approved === true` and `kind === "donor"` (`NOT_APPROVED` 403 otherwise). |
| `caretaker` | Admin-created | Requires Cognito group `caretaker` AND `custom:shelterId` claim (`NO_SHELTER` 403 otherwise). Scoped to their `shelterId` and `${shelterId}-meals`. |
| `coordinator` | Admin-created | Requires Cognito group `coordinator`. Full operational access (viewport tickets, queues, ticket detail + events, close, requeue, volunteer/donor approval, viewport supply). |

### Global Error Response Format
All JSON API errors (except API Gateway authorizer/gateway errors and the WhatsApp webhook) return:
```json
{
  "error": "ERROR_CODE"
}
```
Global handler error codes (`services/src/handlers/api.ts`, `services/src/core/router.ts`, `services/src/local/server.ts`):
- `400` `{ "error": "INVALID_JSON" }` — Malformed JSON request body.
- `401` `{ "error": "UNAUTHENTICATED" }` — Missing principal (on dev server or unauthenticated Lambda invocation); AWS API Gateway Cognito authorizer returns `401` `{ "message": "Unauthorized" }` before Lambda executes.
- `403` `{ "error": "FORBIDDEN" }` — Authenticated user lacks the required Cognito group.
- `404` `{ "error": "NOT_FOUND" }` — Route not matched or resource not found/authorized.
- `413` `{ "error": "TOO_LARGE" }` — Request body exceeds `16384` bytes (16 KB).
- `500` `{ "error": "INTERNAL" }` — Unhandled server exception.

### Pagination, Sorting, and Filtering Conventions
There is **no** generic `page`/`cursor`/`limit`/`sort` query API. Each list endpoint has fixed behavior:
- `GET /volunteer/tickets?near=<geohash5>`: Filters to `matching` / `pending_second_accept` within `20 km` of `near` cell centre, excludes safeguarding/stale/night-unverified tickets, sorts by `priority` DESC then `distanceKm` ASC, capped at `50` items.
- `GET /donor/listings`: Returns donor's own listings newest-first (`createdAt` DESC), capped at `50` items.
- `GET /coordinator/tickets?bbox=<minLat,minLng,maxLat,maxLng>`: Spatial viewport filter (max 36 geohash cells), sorted by queue/status rank (`P0` first, then `escalated`, then others) and `priority` DESC.
- `GET /coordinator/queue?queue=<P0|P2>`: Optional `queue` filter over `escalated` and `stale` tickets, capped at `100` items, sorted by queue/status rank then `priority` DESC.
- `GET /coordinator/supply?bbox=<minLat,minLng,maxLat,maxLng>`: Spatial viewport filter (max 36 geohash cells), unsorted.
- `GET /coordinator/volunteers`: Unfiltered list of all volunteer/donor records (excludes `INVITE#` rows).

---

## 2. Enums & Shared Types

```ts
export type Group = "volunteer" | "coordinator" | "caretaker" | "donor";

export type TicketState =
  | "received"
  | "triaged"
  | "matching"
  | "stale"
  | "escalated"
  | "pending_second_accept"
  | "assigned"
  | "en_route"
  | "awaiting_handoff"
  | "helped"
  | "declined"
  | "not_found"
  | "closed_by_coordinator";

export type ReporterState = "Received" | "Assigned" | "Resolved";

export type Confidence = "high" | "medium" | "low";

export type VolunteerKind = "volunteer" | "partner_vehicle" | "donor";

export type VehicleType = "NONE" | "BIKE" | "SCOOTER" | "CAR" | "VAN";

export type Packaging = "INDIVIDUAL_PACKS" | "BULK_VESSELS";

export type SupplyType = "shelter_bed" | "blanket_bundle" | "meal_point";

export type QueueType = "P0" | "P2";

export type ActorRole = "reporter" | "system" | "volunteer" | "coordinator" | "caretaker" | "donor";

export type CoordinatorCloseReason =
  | "HELPED_CONFIRMED_BY_PHONE"
  | "DECLINED"
  | "NOT_FOUND"
  | "DUPLICATE"
  | "FALSE_REPORT"
  | "HANDED_TO_AUTHORITIES"
  | "OTHER";

export type VolunteerOutcome = "helped" | "declined" | "not_found";

export type VolunteerProgressState = "en_route" | "awaiting_handoff";
```

### Shared Response Shapes

```ts
export interface PresignedPostUpload {
  url: string;
  fields: Record<string, string>; // On AWS: S3 presigned POST policy fields + Content-Type + key. On dev server: { key, "x-max-bytes" }
}

export interface Helpline {
  name: string;   // "Emergency (police, fire, ambulance)" | "Childline" | "Women's helpline"
  number: string; // "112" | "1098" | "181"
}

export interface TicketPreview {
  ticketId: string;
  status: TicketState; // "matching" | "pending_second_accept" when open, or ON_RUN state when assigned
  area: string;        // geohash-6 (~1.2 km)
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
  cookedAt: number;
  temperatureC: number;
  safeUntil: number;
  pickupName: string;
  donorId: string;
}

export interface TicketEvent {
  ticketId: string;
  timestamp: number;
  actorRole: ActorRole;
  actorPseudoId: string;
  fromState: TicketState | "none";
  toState: TicketState;
  reasonCode: string;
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
  helplines?: Helpline[]; // present only when safeguarding === true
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
  place?: "shelter" | "hunger_spot";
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
```

---

## 3. Endpoints

### Public / Citizen Reports

#### `GET /config`
- **Auth Required:** Public
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):**
  ```json
  {
    "serverNow": 1765970000000,
    "emergencyNumber": "112"
  }
  ```
- **Error Responses:** `500` (`INTERNAL`)

#### `POST /reports/upload`
- **Auth Required:** Public
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body:**
  ```json
  {
    "reportId": "string (required, UUID v4)"
  }
  ```
  Validation: `/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/`
- **Success Response (`200`):**
  ```json
  {
    "upload": {
      "url": "string",
      "fields": { "key": "raw/<reportId>.jpg", "Content-Type": "image/jpeg" }
    },
    "serverNow": 1765970000000
  }
  ```
- **Error Responses:**
  - `400` `INVALID_REPORT_ID` — `reportId` missing or not a lowercase UUID v4.
  - `400` `INVALID_JSON` / `413` `TOO_LARGE`

#### Direct Photo Upload (S3 Presigned POST Target)
- **URL:** `upload.url` returned by `/reports/upload`, `/donor/listings/upload`, or `/volunteer/tickets/:id/dropoff-upload`
- **Method:** `POST`
- **Auth Required:** Presigned POST policy (no `Authorization` header)
- **Content-Type:** `multipart/form-data`
  - Append all key-value pairs from `upload.fields` first.
  - Append `file` field last (`image/jpeg`, `1` to `2097152` bytes).
- **Success Response:** `204` (S3 default / dev server) or `201` depending on S3 POST config.
- **Error Responses (Dev server `/dev-upload`):** `400` `BAD_UPLOAD` / `BAD_KEY`, `413` `TOO_LARGE`. (S3 returns XML `400`/`403` on policy mismatch or expiry > 300s.)

#### `POST /reports`
- **Auth Required:** Public
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body:**
  ```json
  {
    "reportId": "string (required, UUID v4)",
    "statusToken": "string (required, /^[A-Za-z0-9_-]{32,128}$/)",
    "lat": "number (required, finite, -90..90)",
    "lng": "number (required, finite, -180..180)",
    "capturedAt": "number (optional, epoch ms; clamped to [serverNow - 24h, serverNow])",
    "childConcern": "boolean (optional; strictly === true sets safeguarding)",
    "taps": {
      "peopleCount": "integer (required if taps present, 1..20)",
      "elderly": "boolean (optional)",
      "noCover": "boolean (optional)",
      "wetClothes": "boolean (optional)",
      "unresponsive": "boolean (optional)",
      "landmark": "string (optional, cleaned to /[\\p{L}\\p{N}\\s,.'-]/u, max 120 chars)"
    }
  }
  ```
  Validation: If `taps` is provided, unknown keys are rejected (`INVALID_TAPS`), `peopleCount` must be integer `1..20`, boolean flags if present must be booleans, `landmark` if present must be string.
- **Success Response (`200`):**
  ```json
  {
    "reportId": "string (UUID v4)"
  }
  ```
- **Error Responses:**
  - `400` `INVALID_REPORT_ID` — Invalid `reportId`.
  - `400` `INVALID_TOKEN` — `statusToken` fails `/^[A-Za-z0-9_-]{32,128}$/`.
  - `400` `INVALID_LOCATION` — `lat`/`lng` missing, non-finite, or out of range.
  - `400` `INVALID_TAPS` — `taps` object malformed or contains unknown keys/invalid values.
  - `409` `REPORT_EXISTS` — `reportId` already exists with a different `statusToken`.
  - `503` `BUSY_RETRY` — Geohash cell lock contention after 4 retries.

#### `GET /reports/:id/status`
- **Auth Required:** Public (requires `x-status-token` header)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Path `:id`: `string` (required, UUID v4; route pattern `[0-9a-f-]{36}`)
  - Header `x-status-token`: `string` (required)
- **Success Response (`200`):**
  ```json
  {
    "state": "Received | Assigned | Resolved",
    "message": "string",
    "emergencyNumber": "112"
  }
  ```
- **Error Responses:**
  - `404` `NOT_FOUND` — Missing/invalid `:id`, missing `x-status-token`, unknown `reportId`, or token mismatch (identical response to prevent oracle probing).

---

### Donor Endpoints

#### `POST /donor/register`
- **Auth Required:** Authenticated (`donor` Cognito group)
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body (optional, defaults to `{}`):**
  ```json
  {
    "whatsapp": "string (optional; whitespace/hyphens stripped, must match /^\\+91[6-9]\\d{9}$/ if non-empty)"
  }
  ```
- **Success Response (`200`):**
  ```json
  {
    "approved": false,
    "whatsapp": true
  }
  ```
- **Error Responses:**
  - `400` `INVALID_PHONE` — `whatsapp` provided (non-empty) and does not match Indian mobile E.164 (`+91[6-9]xxxxxxxxx`).
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`
  - `409` `ALREADY_A_VOLUNTEER` — Existing record in `Volunteers` table has `kind !== "donor"`.
  - `409` `PHONE_ALREADY_SET` — A different WhatsApp number hash is already set on this donor.

#### `GET /donor/me`
- **Auth Required:** Authenticated (`donor` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):**
  If not registered as donor:
  ```json
  { "registered": false }
  ```
  If registered:
  ```json
  {
    "registered": true,
    "approved": true,
    "whatsapp": false
  }
  ```
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`

#### `POST /donor/listings/upload`
- **Auth Required:** Authenticated (`donor` group + `approved === true`)
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body:**
  ```json
  {
    "listingId": "string (required, UUID v4)"
  }
  ```
- **Success Response (`200`):**
  ```json
  {
    "upload": { "url": "string", "fields": { "key": "raw/<listingId>.jpg" } },
    "serverNow": 1765970000000
  }
  ```
- **Error Responses:**
  - `400` `INVALID_LISTING_ID`
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`

#### `POST /donor/listings`
- **Auth Required:** Authenticated (`donor` group + `approved === true`)
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body:**
  ```json
  {
    "listingId": "string (required, UUID v4)",
    "packaging": "\"INDIVIDUAL_PACKS\" | \"BULK_VESSELS\" (required)",
    "portions": "integer (required, 1..500)",
    "cookedAt": "number (required, finite epoch ms; <= now + 2 min; age < maxMinutesSinceCooked [240m default])",
    "temperatureC": "number (required, finite, -30..120; must be >= hotMinC [60] or <= coldMaxC [5])",
    "pickupName": "string (required, non-empty after trim, length <= 80; control chars and < > stripped)",
    "lat": "number (required, finite, -90..90)",
    "lng": "number (required, finite, -180..180)"
  }
  ```
- **Success Response (`200`):**
  ```json
  {
    "listingId": "string (UUID v4)"
  }
  ```
- **Error Responses:**
  - `400` `INVALID_LISTING_ID`
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `409` `LISTING_EXISTS` — `listingId` already exists (owned by another donor or concurrent creation).
  - `422` `INVALID_LISTING` — Missing/malformed fields or out-of-range `portions`/`temperatureC`/`pickupName`/`lat`/`lng`.
  - `422` `COOKED_IN_FUTURE` — `cookedAt > now + 120000`.
  - `422` `TOO_OLD` — `floor((now - cookedAt) / 60000) >= maxMinutesSinceCooked` (default `240`).
  - `422` `TEMPERATURE_UNSAFE` — `temperatureC` in danger zone (`coldMaxC < temperatureC < hotMinC`, default `5 < T < 60`).

#### `GET /donor/listings`
- **Auth Required:** Authenticated (`donor` group + `approved === true`)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):** Array (max 50, newest first):
  ```json
  [
    {
      "listingId": "string",
      "packaging": "INDIVIDUAL_PACKS | BULK_VESSELS",
      "portions": 25,
      "createdAt": 1765970000000,
      "state": "Received | Assigned | Resolved",
      "deliveredAt": 1765973600000,
      "message": "string"
    }
  ]
  ```
  (`deliveredAt` is `number | null`, populated only when `closeReason === "HANDOFF_CONFIRMED"`.)
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`, `403` `NOT_APPROVED`

---

### Volunteer Endpoints

#### `POST /volunteer/register`
- **Auth Required:** Authenticated (`volunteer` Cognito group)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:** None
- **Success Response (`200`):**
  ```json
  {
    "approved": false,
    "verified": false,
    "kind": "volunteer"
  }
  ```
  (If already registered, returns existing `approved`, `verified`, `kind`.)
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`

#### `GET /volunteer/me`
- **Auth Required:** Authenticated (`volunteer` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):**
  If not registered:
  ```json
  { "registered": false }
  ```
  If registered:
  ```json
  {
    "registered": true,
    "approved": true,
    "verified": true,
    "kind": "volunteer | partner_vehicle | donor",
    "activeTicketId": "string | null",
    "buddy": {
      "displayName": "string",
      "verified": true
    }
  }
  ```
  (`buddy` is `null` if unpaired or pairing is not mutual.)
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`

#### `POST /volunteer/buddy/invite`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:** None
- **Success Response (`200`):**
  ```json
  {
    "code": "123456",
    "expiresInMinutes": 10
  }
  ```
  (`code` is a 6-digit string; expires in 10 minutes; single-use.)
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `409` `ALREADY_PAIRED` — Volunteer already has a `buddyId`.
  - `409` `ALREADY_ON_A_RUN` — Volunteer has an `activeTicketId`.
  - `503` `TRY_AGAIN` — Failed to allocate a unique invite code hash after 5 attempts.

#### `POST /volunteer/buddy/join`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json`
- **Path & Query Params:** None
- **Request Body:**
  ```json
  {
    "code": "string (required, trimmed, /^\\d{6}$/)"
  }
  ```
- **Success Response (`200`):**
  ```json
  {
    "paired": true,
    "buddy": {
      "displayName": "string",
      "verified": true
    }
  }
  ```
  (`buddy` is `null` only if partner lookup returns undefined.)
- **Error Responses:**
  - `400` `INVALID_CODE` — `code` is not 6 digits.
  - `400` `CODE_WRONG` — Invite missing, expired, or self-invite (increments `buddyJoinFails`).
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `409` `ALREADY_PAIRED`
  - `409` `CANNOT_PAIR` — Inviter or joiner is already paired, unapproved, or on a run.
  - `429` `TOO_MANY_ATTEMPTS` — `buddyJoinFails >= 5`.

#### `POST /volunteer/buddy/leave`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:** None
- **Success Response (`200`):**
  ```json
  { "paired": false }
  ```
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `409` `NOT_PAIRED` — Volunteer has no `buddyId`.
  - `409` `CANNOT_UNPAIR` — Volunteer or buddy currently has an `activeTicketId`, or pairing mismatch.

#### `GET /volunteer/tickets`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Query `near`: `string` (required, 5-char geohash matching `/^[0123456789bcdefghjkmnpqrstuvwxyz]{5}$/`)
- **Success Response (`200`):** Array of `TicketPreview & { distanceKm: number }` (max 50 items, within `20 km` of `near` cell centre, `distanceKm` rounded to integer):
  ```json
  [
    {
      "ticketId": "string",
      "status": "matching | pending_second_accept",
      "area": "string (geohash-6)",
      "headcount": 1,
      "urgency": 2,
      "confidence": "high | medium | low",
      "ageMinutes": 4,
      "supplyType": "shelter_bed | blanket_bundle | meal_point | null",
      "destinationName": "string | null",
      "night": false,
      "waitingForSecond": false,
      "iAmFirstAcceptor": false,
      "food": null,
      "distanceKm": 3
    }
  ]
  ```
- **Error Responses:**
  - `400` `NEAR_REQUIRED` — `near` missing or invalid geohash-5.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`

#### `GET /volunteer/tickets/:id`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  - **If open** (`matching` / `pending_second_accept`, not safeguarding, and `!nightRun || v.verified`):
    `TicketPreview & { assignedToMe: false }`
  - **If assigned to caller** (`assigned` / `en_route` / `awaiting_handoff` and caller in `team`):
    ```json
    {
      "...TicketPreview": "...",
      "assignedToMe": true,
      "lat": 23.35,
      "lng": 85.31,
      "pickupName": "string | null",
      "landmarks": ["string"],
      "teamSize": 1,
      "destination": {
        "name": "string",
        "type": "shelter_bed | blanket_bundle | meal_point",
        "lat": 23.39,
        "lng": 85.32,
        "quantity": 1
      },
      "blurredImageUrl": "string | null",
      "requiresHandoffCode": true
    }
    ```
    (`destination` is `null` if no `supplyHold`; `requiresHandoffCode` is `true` for `shelter_bed` or `meal_point`.)
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `404` `NOT_FOUND` — Ticket missing, closed, safeguarding, night-restricted for unverified volunteer, or assigned to another team.

#### `POST /volunteer/tickets/:id/accept`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  - First volunteer on a night run (non-`partner_vehicle`, unpaired):
    ```json
    { "status": "pending_second_accept" }
    ```
  - Assigned (day run, `partner_vehicle`, paired buddy team, or second volunteer at night):
    ```json
    { "status": "assigned" }
    ```
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `409` `ALREADY_ON_A_RUN` — Volunteer already has another `activeTicketId`.
  - `409` `BUDDY_BUSY` — Paired buddy currently has an `activeTicketId`.
  - `409` `NOT_ACCEPTING` — Ticket missing or not in `matching`/`pending_second_accept`.
  - `409` `NOT_DISPATCHABLE` — Ticket has `safeguarding: true`.
  - `409` `STALE` — Ticket became stale by clock (also escalates ticket to P2).
  - `409` `VEHICLE_REQUIRED` — Food run with `BULK_VESSELS` and neither volunteer nor buddy has `CAR`/`VAN`.
  - `409` `NOT_VERIFIED_FOR_NIGHT` — Night run and acceptor is not `verified`.
  - `409` `SAME_VOLUNTEER` — First acceptor tried to accept second slot.
  - `409` `PAIR_NOT_VERIFIED` — Paired buddy team at night where at least one is not `verified`.
  - `409` `PAIR_NEEDS_OPEN_TICKET` — Paired buddy team tried to accept a ticket already in `pending_second_accept`.
  - `409` `CONFLICT` — Optimistic lock / conditional write failed.

#### `POST /volunteer/tickets/:id/withdraw`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  - If withdrawing from `pending_second_accept` as `firstAcceptorId`:
    ```json
    { "status": "matching" }
    ```
  - If withdrawing from `assigned` / `en_route` / `awaiting_handoff` as team member (escalates ticket to P2 and releases hold/team):
    ```json
    { "status": "released" }
    ```
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `404` `NOT_FOUND`
  - `409` `NOT_ON_TEAM` — Ticket not in valid state or caller not on team.
  - `409` `CONFLICT`

#### `POST /volunteer/tickets/:id/progress`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json`
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Request Body:**
  ```json
  {
    "to": "\"en_route\" | \"awaiting_handoff\" (required)"
  }
  ```
  State rules: `"en_route"` allowed from `assigned`; `"awaiting_handoff"` allowed from `assigned` or `en_route`.
- **Success Response (`200`):**
  ```json
  { "status": "en_route | awaiting_handoff" }
  ```
- **Error Responses:**
  - `400` `INVALID_STATE` — `to` is not `"en_route"` or `"awaiting_handoff"`.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `404` `NOT_FOUND` — Ticket missing or caller not in `team`.
  - `409` `CONFLICT` — Invalid current status for transition or version mismatch.

#### `POST /volunteer/tickets/:id/dropoff-upload`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  ```json
  {
    "key": "dropoff/<ticketId>/<uuid>.jpg",
    "upload": { "url": "string", "fields": { "key": "dropoff/<ticketId>/<uuid>.jpg" } }
  }
  ```
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `404` `NOT_FOUND` — Ticket missing, not in `assigned`/`en_route`/`awaiting_handoff`, or caller not on `team`.

#### `POST /volunteer/tickets/:id/close`
- **Auth Required:** Authenticated (`volunteer` group + `approved === true`, `kind !== "donor"`)
- **Content-Type:** `application/json`
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Request Body:**
  ```json
  {
    "outcome": "\"helped\" | \"declined\" | \"not_found\" (required)",
    "photoKey": "string (required when outcome === \"helped\"; must start with \"dropoff/<ticketId>/\" and exist in S3)",
    "code": "string (required when outcome === \"helped\" and supplyHold.type is \"shelter_bed\" or \"meal_point\"; 4-8 digits)"
  }
  ```
- **Success Response (`200`):**
  ```json
  { "status": "helped | declined | not_found" }
  ```
- **Error Responses:**
  - `400` `INVALID_OUTCOME` — `outcome` not one of `"helped" | "declined" | "not_found"`.
  - `400` `PHOTO_REQUIRED` — `outcome === "helped"` and `photoKey` missing, wrong prefix, or object does not exist in S3.
  - `400` `CODE_NOT_ISSUED` — Shelter/meal handoff requires caretaker code, and none was issued yet.
  - `400` `CODE_USED` / `CODE_LOCKED` / `CODE_EXPIRED` — Handoff code already used, reached 5 failed attempts, or past 2h TTL.
  - `400` `CODE_WRONG` — Handoff code mismatch or not 4–8 digits (note: increments attempt counter first).
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NOT_APPROVED`
  - `404` `NOT_FOUND` — Ticket missing, not in `ON_RUN`, or caller not on `team`.
  - `409` `CONFLICT`

---

### Caretaker Endpoints

#### `GET /caretaker/incoming`
- **Auth Required:** Authenticated (`caretaker` group + `custom:shelterId` claim)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):** Combined list of `ON_RUN` (`assigned`, `en_route`, `awaiting_handoff`) tickets held at `shelterId` or `${shelterId}-meals` (no coordinates or volunteer PII):
  ```json
  [
    {
      "ticketId": "string",
      "ref": "string (first 8 chars of ticketId)",
      "status": "assigned | en_route | awaiting_handoff",
      "people": 1,
      "food": {
        "packaging": "INDIVIDUAL_PACKS | BULK_VESSELS",
        "portions": 25
      },
      "codeIssued": false
    }
  ]
  ```
  (`people` is `0` for food runs; `food` is `null` for person/report runs.)
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`, `403` `NO_SHELTER`

#### `POST /caretaker/tickets/:id/code`
- **Auth Required:** Authenticated (`caretaker` group + `custom:shelterId` claim)
- **Content-Type:** `application/json` (body ignored)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  ```json
  {
    "code": "482910",
    "expiresAt": 1765977200000
  }
  ```
  (`code` is 6 digits by default via `HANDOFF_CODE_DIGITS`, TTL is `2 hours`; plaintext returned once.)
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN` / `403` `NO_SHELTER`
  - `404` `NOT_FOUND` — Ticket missing, not in `ON_RUN`, or `supplyHold.itemId` does not match `shelterId` or `${shelterId}-meals`.
  - `409` `CONFLICT`
  - `429` `TOO_MANY_CODES` — Already issued `3` codes (`MAX_CODES_PER_TICKET`) for this ticket.

---

### Coordinator Endpoints

#### `GET /coordinator/tickets`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Query `bbox`: `string` (required, `"minLat,minLng,maxLat,maxLng"` where `minLat < maxLat`, `minLng < maxLng`, valid lat/lng, and viewport covers `<= 36` geohash precision-5 or precision-4 cells)
- **Success Response (`200`):** `CoordinatorTicketView[]` (open tickets inside `bbox`, sorted by P0/escalated/other then `priority` DESC).
- **Error Responses:**
  - `400` `BBOX_REQUIRED` — `bbox` missing or malformed.
  - `400` `VIEWPORT_TOO_LARGE` — `bbox` requires `> 36` geohash-4 partitions.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`

#### `GET /coordinator/queue`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Query `queue`: `"P0" | "P2"` (optional)
- **Success Response (`200`):** `CoordinatorTicketView[]` (tickets in `escalated` or `stale` status, max 100, sorted by P0/escalated/stale then `priority` DESC).
- **Error Responses:**
  - `400` `INVALID_QUEUE` — `queue` provided and not `"P0"` or `"P2"`.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`

#### `GET /coordinator/tickets/:id`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Success Response (`200`):**
  `CoordinatorTicketView & { blurredImageUrl: string | null, events: TicketEvent[] }`
- **Error Responses:**
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`
  - `404` `NOT_FOUND`

#### `POST /coordinator/tickets/:id/close`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json`
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Request Body:**
  ```json
  {
    "reason": "HELPED_CONFIRMED_BY_PHONE | DECLINED | NOT_FOUND | DUPLICATE | FALSE_REPORT | HANDED_TO_AUTHORITIES | OTHER (required)"
  }
  ```
  State mapping: `"DECLINED"` -> `"declined"`, `"NOT_FOUND"` -> `"not_found"`, all others -> `"closed_by_coordinator"`. Only `"HELPED_CONFIRMED_BY_PHONE"` consumes held supply; others release it.
- **Success Response (`200`):**
  ```json
  { "status": "declined | not_found | closed_by_coordinator" }
  ```
- **Error Responses:**
  - `400` `INVALID_REASON`
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`
  - `404` `NOT_FOUND`
  - `409` `ALREADY_CLOSED` — Ticket is already in a terminal state.
  - `409` `CONFLICT`

#### `POST /coordinator/tickets/:id/requeue`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json`
- **Path & Query Params:**
  - Path `:id`: `string` (required, `[0-9a-f-]{36}`)
- **Request Body:**
  - Optional if ticket already has `triage` and `urgency`.
  - Required if `!t.triage || !t.urgency`:
    ```json
    {
      "headcount": "integer (1..20)",
      "urgency": "1 | 2 | 3"
    }
    ```
- **Success Response (`200`):**
  ```json
  { "status": "triaged" }
  ```
- **Error Responses:**
  - `400` `MANUAL_TRIAGE_REQUIRED` — Missing/invalid `headcount` (`1..20`) or `urgency` (`1 | 2 | 3`) when ticket lacks triage.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`
  - `404` `NOT_FOUND`
  - `409` `SAFEGUARDING_NOT_DISPATCHABLE` — `t.safeguarding === true`.
  - `409` `NOT_REQUEUEABLE` — Ticket status is not `"escalated"` or `"stale"`.
  - `409` `CONFLICT`

#### `GET /coordinator/volunteers`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:** None
- **Success Response (`200`):** `VolunteerRecord[]`
- **Error Responses:** `401` `UNAUTHENTICATED`, `403` `FORBIDDEN`

#### `POST /coordinator/volunteers/:id/approve`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json`
- **Path & Query Params:**
  - Path `:id`: `string` (required, `/^[A-Za-z0-9_-]{1,64}$/`)
- **Request Body:**
  ```json
  {
    "approved": "boolean (optional; defaults to true unless === false)",
    "verified": "boolean (optional; strictly === true sets true; forced false for donors)",
    "kind": "\"volunteer\" | \"partner_vehicle\" (optional; any value !== \"partner_vehicle\" sets \"volunteer\"; donors always remain \"donor\")",
    "vehicleType": "\"NONE\" | \"BIKE\" | \"SCOOTER\" | \"CAR\" | \"VAN\" (optional; defaults to current or \"NONE\"; forced \"NONE\" for donors)"
  }
  ```
- **Success Response (`200`):**
  ```json
  {
    "volunteerId": "string",
    "approved": true,
    "verified": true,
    "kind": "volunteer | partner_vehicle | donor",
    "vehicleType": "NONE | BIKE | SCOOTER | CAR | VAN"
  }
  ```
- **Error Responses:**
  - `400` `INVALID_VEHICLE` — `vehicleType` provided and not in `VEHICLE_TYPES`.
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`
  - `404` `NOT_FOUND` — Volunteer/donor record does not exist.
  - `409` `CONFLICT`

#### `GET /coordinator/supply`
- **Auth Required:** Authenticated (`coordinator` Cognito group)
- **Content-Type:** `application/json` (no request body)
- **Path & Query Params:**
  - Query `bbox`: `string` (required, `"minLat,minLng,maxLat,maxLng"`, same rules as `/coordinator/tickets`)
- **Success Response (`200`):** `SupplyItem[]` (items within `bbox`; sharded shelters return summed `available` across shards).
- **Error Responses:**
  - `400` `BBOX_REQUIRED` / `400` `VIEWPORT_TOO_LARGE`
  - `401` `UNAUTHENTICATED` / `403` `FORBIDDEN`

---

### WhatsApp Cloud API Webhook (External Integration, Optional Stack Feature)
Created only when `whatsapp.mode === "cloud-api"` in CDK props (`services/src/handlers/whatsappWebhook.ts`). Not used by the web frontend.

- **`GET /whatsapp/webhook`:** Public Meta verification check. Query params `hub.mode="subscribe"`, `hub.verify_token`, `hub.challenge` (`^[A-Za-z0-9_-]{1,200}$`). Returns `200 text/plain` with challenge, or `403`.
- **`POST /whatsapp/webhook`:** Validates `X-Hub-Signature-256: sha256=<hex>` against Meta `appSecret`, forwards valid messages to SNS. Returns `200 text/plain` (or `401` bad signature, `400` bad JSON).

---

### Local Dev-Only Endpoints (`services/src/local/server.ts`)
Only mounted when running the local dev server (`npm run dev`), **not** deployed on AWS:
- `POST /dev-upload` — `multipart/form-data` stand-in for S3 presigned POST (`key`, `file`). Returns `204` or `400`/`413`.
- `GET /dev-image/:key` — Serves `blurred/*` images (`image/jpeg`, `cache-control: no-store`). Never serves `raw/`. Returns `200` or `404`.
- `GET /dev/state` — Returns `{ supply, volunteers, notifications }` (last 20 mock notifications).
- `POST /dev/clock` — Body `{ offsetMs?: number }`; shifts dev server clock and returns `{ now: number }`.

---

## 4. Frontend Integration Notes

1. **CORS & Headers:**
   - AWS API Gateway allows `GET, POST, OPTIONS`, origins from `ALLOWED_ORIGIN` (`https://main.<amplify-app-id>.amplifyapp.com` + `webOrigins` in `infra/cdk.json`, e.g., `http://localhost:5173`), and headers `content-type,authorization,x-status-token`.
   - AWS Gateway 4XX/5XX responses return `Access-Control-Allow-Origin: *`.
   - Lambda responses include `cache-control: no-store`.
   - S3 bucket CORS allows `POST` from `origins` with `allowedHeaders: ['*']`, `maxAge: 3000`.
   - Local dev server also allows `x-dev-user,x-dev-role,x-dev-shelter`.

2. **Rate Limits & WAF:**
   - AWS API Gateway stage throttling: `50 req/sec` steady rate limit, `100` burst limit.
   - AWS WAFv2 (`ApiWaf`) rate-limits `/v1/reports*` at `2000` requests per 5 minutes per IP, plus `AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`.
   - Application-level limits:
     - JSON request bodies capped at `16 KB` (`413 TOO_LARGE`).
     - Photo uploads capped at `2 MB` (`2097152` bytes), `image/jpeg` only.
     - Buddy join locks at `5` wrong attempts (`429 TOO_MANY_ATTEMPTS`).
     - Caretaker handoff code issuance capped at `3` codes per ticket (`429 TOO_MANY_CODES`); verification locks at `5` wrong attempts (`400 CODE_LOCKED`).

3. **Real-Time Events & Polling:**
   - There are **no** WebSockets or SSE endpoints. The backend relies on client polling (`web/src/lib/usePoll.ts`) with `cache-control: no-store`.
   - Sending `near=<geohash5>` on `GET /volunteer/tickets` also updates the volunteer's coarse shift area (`areaCell`, `areaZone`, `areaSeenAt`), throttled to one DB write every 5 minutes (`AREA_REFRESH_MS`), which keeps the volunteer eligible for wave dispatch (`ON_SHIFT_MS = 12h`).

4. **Important Implementation Quirks:**
   - **Cognito Token Type:** Send the Cognito **ID token** (not Access token) in the `Authorization` header; `principalFrom()` reads `sub`, `cognito:groups`, `given_name`/`name`, and `custom:shelterId` from authorizer claims.
   - **Two-Step Image Uploads:** Reports (`/reports/upload` -> S3 -> `/reports`), food listings (`/donor/listings/upload` -> S3 -> `/donor/listings`), and drop-offs (`/volunteer/tickets/:id/dropoff-upload` -> S3 -> `/volunteer/tickets/:id/close`) require generating a client UUID v4 (`reportId`/`listingId`), uploading the JPEG to S3 *before* calling the submit/close endpoint, and submitting with the same ID / returned `key`.
   - **S3 Presigned POST Field Order:** Append every entry of `upload.fields` to `FormData` *before* appending `file`.
   - **Client-Side Clock Skew:** `POST /reports/upload`, `POST /donor/listings/upload`, and `GET /config` return `serverNow` so clients can detect/correct clock skew (e.g., `capturedAt` is clamped to `<= serverNow`, and `cookedAt` rejects `> now + 2m`).
   - **Privacy & Terminal Scrubbing:** Never expect `lat`/`lng` on open volunteer previews (`area` geohash-6 only), caretaker views, or donor views. On terminal states (`helped`, `declined`, `not_found`, `closed_by_coordinator`), `lat`/`lng` are truncated to the `geohash6` centre and all image keys are deleted.
   - **Night Rule (22:00–06:00 IST):** Runs starting or ending in this window require either a `partner_vehicle` (must be `verified`), a pre-paired `buddy` team (both `verified`), or two separate `verified` volunteers (`pending_second_accept` -> `assigned`).
