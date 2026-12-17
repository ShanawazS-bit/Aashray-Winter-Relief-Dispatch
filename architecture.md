# Architecture (as built)

The spec is `Source-of-Truth.md`. This file describes the code that implements it, and the decisions taken where the spec and `claude.md` disagree. If code and this file disagree, ask.

## The loop

```
PWA (citizen, no login)
  POST /reports/upload  -> presigned POST to s3://…/raw/<reportId>.jpg (2 MB max)
  POST /reports         -> dedupe (geohash-7 + 8 neighbours, lock items) -> ticket "received"
                           -> StartExecution (on submit, NOT on the S3 event)

Step Functions (Standard)
  Resume? ─no─> Blur ─> Triage ─> Match ─> AwaitAccept (waitForTaskToken, 15 min) ─> Done
             └yes────────────────┘
  any failure or timeout ─> Escalate (coordinator queue P0 or P2, plus an SNS alert)

Triage      no model (decided 2026-12-17, from Aashray v3). The reporter taps people count, no
            cover, wet clothes, elderly, not responding, landmark. Code: child flag -> P0
            safeguarding; not responding -> P0 medical; urgency = 1 + (no cover, wet, elderly), max 3.
            No taps (WhatsApp) -> 1 person, urgency 1, medium confidence. With taps, a photo with
            nobody in shot (surroundings, not faces) is whole-frame blurred and still dispatched.
Match       Cedar (Verified Permissions BatchIsAuthorized) decides which supply is allowed;
            Amazon Location CalculateRouteMatrix orders it by road time (straight line if it fails).
AwaitAccept wave 1: the closest 5 free volunteers; an EventBridge Scheduler one-off timer sends
            wave 2 (the next 10) 90 s later unless someone accepted. At night, verified only.
Accept      starts a 20-minute no-movement timer; going en route deletes it. If it fires, the
            team and the hold are released and the ticket goes back to Match (NO_MOVEMENT_REQUEUE).

Volunteer (Cognito, approved)  POST /volunteer/tickets/{id}/accept   -> conditional transition + SendTaskSuccess (exactly once)
Caretaker (Cognito, shelterId) POST /caretaker/tickets/{id}/code     -> server-generated code, stored hashed, returned once
Caretaker                      GET|POST /caretaker/stock             -> its own beds and meal point only: free count now (0-990),
                                                                         open tonight; marks it confirmed. Holds already taken stay.
Coordinator                    POST /coordinator/supply/{itemId}/stock -> the same for any item (blanket depots).
Volunteer                      POST /volunteer/tickets/{id}/close    -> needs drop-off photo AND code for a shelter transfer
Reporter                       GET  /reports/{id}/status             -> Received | Assigned | Resolved, nothing else
Reporter                       POST /reports/{id}/cancel             -> own report only (not merged with others), never safeguarding,
                                                                         only before any volunteer accepts; closes, releases the hold.
Volunteer (on the team)        POST /volunteer/tickets/{id}/position -> while assigned/en route/at handoff; one fix per 10 s, no version
                                                                         bump; coordinators only (teamPosition); scrubbed at close.

Food run (donor, Cognito group "donor", coordinator-approved)
  POST /donor/listings/upload -> presigned POST for the tray photo
  POST /donor/listings        -> packaging, portions, pickup point, optional readyAt.
                                 Invalid: 422, never a run. Ready now: the workflow starts.
                                 readyAt (15 min-24 h ahead): status "booked", on the coordinator map,
                                 no workflow; EventBridge Scheduler timer book-<id> at readyAt + window.
                                 Space at the best meal point (same ranking as Match) is held until that
                                 deadline; none free is not an error (Match tries again when ready).
  POST /donor/listings/{id}/ready -> releases the booking's hold, booked -> received (window restarts now),
                                 workflow starts; Match takes the best place again.
  Timer booking_expiry        -> still booked: closed_by_coordinator, BOOKING_EXPIRED, raw photo and hold released.
  Same workflow: Blur (faces only; an empty tray photo is not suspicious) -> food check in code
  (no model) -> Match to a meal point -> waves -> accept -> caretaker code + drop-off photo.
  INDIVIDUAL_PACKS: any volunteer; any meal point with room.
  BULK_VESSELS:     only a team bringing a CAR or VAN (set by a coordinator); only a meal point
                    with the headcount and utensils (servesBulk). Night rule unchanged.

WhatsApp front door (AWS End User Messaging Social -> SNS, own KMS key -> WhatsApp Lambda;
  or Meta Cloud API -> API Gateway /whatsapp/webhook -> signature check -> same SNS topic)
  Sender = keyed hash of the number (never stored or logged). Chat state: Tickets CHAT#<hash>, TTL 1 day,
  version-guarded; each message id handled once; 30 messages an hour per sender.
  First reply leads with 112.
  Citizen: photo (GetWhatsAppMessageMedia -> raw/<reportId>.jpg) + location pin, either order
           -> submitReport (the same dedupe and workflow; it starts when the second part arrives,
           not on an S3 event). CHILD -> safeguarding. STATUS -> Received | Assigned | Resolved.
  Donor (number linked on /donor, coordinator-approved): voice note -> voice/<id>.ogg -> Groq
           Whisper (org SCP blocks Transcribe; one HTTPS call, audio deleted at once) -> Bedrock extracts
           portions, packaging and picks one of the donor's own past pickup points by number ->
           validated in code. Then tray photo, pickup pin if no point matched -> postListing
           (the same checks as the app). A voice note may say a later ready time: the model gives
           only "HH:MM"; code makes it the next such IST time within 15 min-24 h (bad time: unclear).
           Then no photo is needed; the donor's next photo is the tray photo and marks it ready.
```

## Code layout

| Path | What |
| --- | --- |
| `services/src/lib/` | Pure rules: states and reporter mapping, night rule (with buddy pairs), freshness, geohash, tap triage rules, handoff codes, matching, Cedar request building (`supplyPolicy.ts`), travel ranking (`routes.ts`), bed shards (`shards.ts`). |
| `services/policies/` | Cedar schema and policies for supply allocation, deployed to Verified Permissions and checked locally with the Cedar engine in tests. |
| `services/src/core/` | Use cases and the router. Depend only on the ports in `core/ports.ts`. |
| `services/src/adapters/aws/` | DynamoDB, S3, Rekognition, Bedrock, Step Functions, Verified Permissions, Amazon Location routes, EventBridge Scheduler, SNS. |
| `services/src/adapters/memory/` | Same ports in memory, for tests and local dev. `LocalWorkflow` mirrors the state machine. |
| `services/src/handlers/` | Thin Lambda entry points. One API Lambda per audience (public, volunteer, caretaker, coordinator), one per workflow step. |
| `services/src/local/server.ts` | Local dev server: same router, in-memory deps, dev-only auth headers. Never deployed. |
| `infra/` | One CDK stack. |
| `web/` | React + Vite PWA. Staff screens are lazy-loaded so the citizen page stays ~60 KB gzipped. |

## Data (four tables)

| Table | Keys | Items |
| --- | --- | --- |
| Tickets | `pk` | food runs (tickets with `food` and `donorId`; GSI `byDonor`, sparse, sort `createdAt`), tickets (`pk = ticketId`), report records (`REPORT#<reportId>`), dedupe lock items (`LOCK#<geohash7>`), WhatsApp chat sessions (`CHAT#<senderHash>`, TTL 1 day; no phone number). GSIs `byOpenZone` (sparse: `openZone` = geohash-4, sort `geohash7`; removed on every terminal transition) and `byStatus` (sort `createdAt`). |
| Supply | `pk` | supply items (with `zone` = geohash-4, optional `active`, `safeUntil`, `shards`; type `meal_point` = `<placeId>-meals` with `available` portions tonight, `servesBulk`, `placeId`), hold items (`HOLD#<ticketId>`, no zone, with `allocation` per shard when sharded), bed shards (`SHARD#<itemId>#<k>`, no zone). GSI `byZone` (sort `itemId`). A shelter of 30+ beds keeps its stock in shards of about 10; its own row has `available` 0 and reads sum the shards. |
| Volunteers | `volunteerId` (Cognito sub) | `approved`, `verified`, `kind` (`donor` for caterers: never on runs), `vehicleType` (set by a coordinator), `activeTicketId`, `buddyId`, rough area (`areaCell` geohash-5, `areaZone` geohash-4, `areaSeenAt`). Buddy invites `INVITE#<hashed code>` (TTL). GSI `byArea` (`areaZone`, sort `volunteerId`). Donors may carry `phoneHash` (keyed hash of their WhatsApp number, set once); sparse GSI `byPhone`. |
| Events | `ticketId`, `sk` (ticket version, `v` + 10 digits: order of changes, never overwritten) | fixed schema only: timestamp, actorRole, actorPseudoId, fromState, toState, reasonCode. |

### Read paths (no whole-table fetches)

Every Query and Scan follows `LastEvaluatedKey` (`collectPages` in `adapters/aws/dynamoRepo.ts`), because DynamoDB applies `Limit` before `FilterExpression` and a filtered page can come back short or empty while more matches remain. Filters are pushed into keys wherever possible.

| Screen or step | Reads |
| --- | --- |
| Dedupe | `byOpenZone`, `openZone = zone AND geohash7 = cell` for the cell and its 8 neighbours, then a strong re-read. |
| Volunteer inbox | The phone sends only a geohash-5 cell (`?near=`, ~4.9 km). `byOpenZone` for the 3x3 zones around it, then 20 km radius, top 50. |
| Matching | `byZone` for the 3x3 zones around the ticket (>= 19.5 km each way), filtered to in-stock, active, still-safe stock. |
| Coordinator live map and supply | `?bbox=` viewport. Covering geohash cells (precision 5, else 4, at most 36 partitions; larger is `400 VIEWPORT_TOO_LARGE`). |
| Coordinator queue | `byStatus` for `escalated` and `stale`, newest first, capped at 100, statewide. `?queue=P0` or `P2` is a server-side filter, so P2 volume never pushes a P0 ticket out of its list. |
| Caretaker incoming | `byStatus` for on-run states, filtered to their shelter. |
| Notify volunteers (waves) | `byArea` for the 3x3 zones around the ticket, filtered on the server to approved, free, seen in the last 12 h (and verified at night), then nearest first. The inbox records the volunteer's ~5 km cell at most every 5 minutes; nothing finer is ever stored. |

Locks and report records live in Tickets so the stack keeps the four tables `claude.md` asks for (the spec lists a separate Locks table).

## Decisions where the specs disagree

| Conflict | Decision | How to change |
| --- | --- | --- |
| Handoff code: `claude.md` says 4 digits, spec says 6 | **6 digits** (stronger with 5 attempts). | `handoffCodeDigits` in `infra/cdk.json` (stored in SSM `/wrd/handoff/code-digits`). |
| Locks table vs four tables | Lock items in Tickets (see above). | n/a |
| Who sees the code | Caretaker generates it on their screen and reads it out; the volunteer enters it. This proves the caretaker is present. | n/a |
| Cedar and Location Service | Built (Tier 2). `isEligible()` stays as a cheap prefilter; Cedar has the final say, and a test checks the two agree on 3000 random cases. Values such as `secondsUntilUnsafe` are computed in code and passed as context. If Verified Permissions is unreachable, matching fails closed (escalates). Location ranking falls back to straight-line estimates. | Policies in `services/policies/`. |
| Buddy teams | A pair forms at shift start with a 6-digit code (hashed, 10 minutes, single use, 5 wrong tries lock). A paired volunteer's accept claims both in one transaction. At night both must be verified, which then meets the two-person rule. | `MAX_BUDDY_JOIN_FAILS` in `core/volunteer.ts`. |
| P0 / P2 alerts | SNS topics with email subscriptions only (context `alertEmail`), never SMS. The message has the ticket id and a reason code, no location. A failed alert is logged; the escalation stands. The coordinator screen plays a sound for new P0 tickets once sound is switched on. | n/a |
| Food rescue (Tier 3 in Source-of-Truth.md) | Built at the team's request. A listing starts its own food run; it never decays like a report but stops being dispatchable at ready time + the pickup window (checked at the food check and at matching, not after a volunteer accepts), and is never a dedupe target. No cooked time or temperature (decided 2026-12-17): the volunteer judges the food at pickup. A donor can book ahead (ready at); nothing is dispatched until they mark it ready with the tray photo. Packs go to meal points, not yet to individual people sleeping outside. | `PICKUP_WINDOW_MS` (3 h) in `services/src/lib/food.ts` is a PLACEHOLDER to agree with partner NGOs. A booking holds meal point space until its deadline; at Food ready the hold is released and Match takes the best place again (shortcut: another run could take that space in between). |
| WhatsApp (decided 2026-12-17) | WhatsApp is the front door for citizens and mess managers; the PWA stays for volunteers, coordinators and caretakers. Citizen photos pass through Meta's servers before our blur: accepted by the team. 112 comes in the first reply, not before the first message. Replies are free-form, so they only work within WhatsApp's 24-hour window; pushed Assigned/Resolved updates need approved templates (not built: citizens type STATUS). Amazon Connect was dropped: it cannot order Indian numbers. | Context `whatsappWabaId` and `whatsappPhoneNumberId` (after linking the WABA in the console), or `whatsappMetaPhoneNumberId` for Meta's Cloud API directly (decided 2026-12-17 for the demo on Meta's test number: public webhook checked with the app secret, token in Secrets Manager). Absent: no WhatsApp resources. |
| Timers | One-off EventBridge Scheduler schedules (group `wrd-timers`, delete after run) call one timer Lambda. Delivery is at least once, so wave and no-movement handlers check ticket state and version and do nothing if it changed. | `WAVES`, `WAVE_GAP_MS`, `NO_MOVEMENT_MS` in `core/dispatch.ts`. |
| Freshness timers (Tier 2) | Computed lazily from timestamps at match and accept time, so they need no scheduler. A 5-minute EventBridge Scheduler sweep releases expired supply holds. | n/a |
| Region | The stack runs in `ap-southeast-2` (Sydney), the AWS project's Region, so all data (tickets, images, users) is stored in Australia, not India. Nova 2 Lite is reached only through `global.amazon.nova-2-lite-v1:0` there, which can route inference to any Region. Only donor voice-note transcripts are sent (report photos no longer go to a model). | `bedrockModelId` in `infra/cdk.json`. Confirm with the NGO partner. |

## Privacy controls in code

- Blur runs before anything else reads the image. If Rekognition finds nobody, the whole frame is pixelated; the ticket escalates unless the reporter answered the taps (then the photo is of the surroundings, as the report screen asks). If blur fails, the ticket escalates and the raw image stays quarantined (1-day lifecycle) and is never shown.
- Only the blur Lambda can read `raw/` (IAM, tested in `infra/test`).
- On close: GPS is truncated to the geohash-6 centre, and the blurred image, drop-off photo, task token and code hash are removed.
- Logs go through an allowlist (`lib/log.ts`). Step Functions logs exclude execution data.
- Exact location goes to the assigned team and coordinators only (enforced in `core/volunteer.ts`, tested).
- Safeguarding tickets (the reporter's child flag, on the app or WhatsApp CHILD) never reach dispatch, even on requeue.
