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
  any failure or timeout ─> Escalate (coordinator queue)

Volunteer (Cognito, approved)  POST /volunteer/tickets/{id}/accept   -> conditional transition + SendTaskSuccess (exactly once)
Caretaker (Cognito, shelterId) POST /caretaker/tickets/{id}/code     -> server-generated code, stored hashed, returned once
Volunteer                      POST /volunteer/tickets/{id}/close    -> needs drop-off photo AND code for a shelter transfer
Reporter                       GET  /reports/{id}/status             -> Received | Assigned | Resolved, nothing else
```

## Code layout

| Path | What |
| --- | --- |
| `services/src/lib/` | Pure rules: states and reporter mapping, night rule, freshness, geohash, triage schema, handoff codes, matching. |
| `services/src/core/` | Use cases and the router. Depend only on the ports in `core/ports.ts`. |
| `services/src/adapters/aws/` | DynamoDB, S3, Rekognition, Bedrock, Step Functions. |
| `services/src/adapters/memory/` | Same ports in memory, for tests and local dev. `LocalWorkflow` mirrors the state machine. |
| `services/src/handlers/` | Thin Lambda entry points. One API Lambda per audience (public, volunteer, caretaker, coordinator), one per workflow step. |
| `services/src/local/server.ts` | Local dev server: same router, in-memory deps, dev-only auth headers. Never deployed. |
| `infra/` | One CDK stack. |
| `web/` | React + Vite PWA. Staff screens are lazy-loaded so the citizen page stays ~60 KB gzipped. |

## Data (four tables)

| Table | Keys | Items |
| --- | --- | --- |
| Tickets | `pk` | tickets (`pk = ticketId`), report records (`REPORT#<reportId>`), dedupe lock items (`LOCK#<geohash7>`). GSIs `byOpenZone` (sparse: `openZone` = geohash-4, sort `geohash7`; removed on every terminal transition) and `byStatus` (sort `createdAt`). |
| Supply | `pk` | supply items (with `zone` = geohash-4, optional `active`, `safeUntil`), hold items (`HOLD#<ticketId>`, no zone). GSI `byZone` (sort `itemId`). |
| Volunteers | `volunteerId` (Cognito sub) | `approved`, `verified`, `kind`, `activeTicketId`. |
| Events | `ticketId`, `sk` (ticket version, `v` + 10 digits: order of changes, never overwritten) | fixed schema only: timestamp, actorRole, actorPseudoId, fromState, toState, reasonCode. |

### Read paths (no whole-table fetches)

Every Query and Scan follows `LastEvaluatedKey` (`collectPages` in `adapters/aws/dynamoRepo.ts`), because DynamoDB applies `Limit` before `FilterExpression` and a filtered page can come back short or empty while more matches remain. Filters are pushed into keys wherever possible.

| Screen or step | Reads |
| --- | --- |
| Dedupe | `byOpenZone`, `openZone = zone AND geohash7 = cell` for the cell and its 8 neighbours, then a strong re-read. |
| Volunteer inbox | The phone sends only a geohash-5 cell (`?near=`, ~4.9 km). `byOpenZone` for the 3x3 zones around it, then 20 km radius, top 50. |
| Matching | `byZone` for the 3x3 zones around the ticket (>= 19.5 km each way), filtered to in-stock, active, still-safe stock. |
| Coordinator live map and supply | `?bbox=` viewport. Covering geohash cells (precision 5, else 4, at most 36 partitions; larger is `400 VIEWPORT_TOO_LARGE`). |
| Coordinator queue | `byStatus` for `escalated` and `stale`, newest first, capped at 100, statewide. |
| Caretaker incoming | `byStatus` for on-run states, filtered to their shelter. |
| Notify volunteers | Paged Scan of Volunteers with the approved/free/verified filter on the server. Volunteers have no location yet, so this is the one remaining scan; the next step is a sparse index once volunteers have a home zone. |

Locks and report records live in Tickets so the stack keeps the four tables `claude.md` asks for (the spec lists a separate Locks table).

## Decisions where the specs disagree

| Conflict | Decision | How to change |
| --- | --- | --- |
| Handoff code: `claude.md` says 4 digits, spec says 6 | **6 digits** (stronger with 5 attempts). | `handoffCodeDigits` in `infra/cdk.json` (stored in SSM `/wrd/handoff/code-digits`). |
| Locks table vs four tables | Lock items in Tickets (see above). | n/a |
| Who sees the code | Caretaker generates it on their screen and reads it out; the volunteer enters it. This proves the caretaker is present. | n/a |
| Cedar and Location Service in Tier 1 | The build order says plain code first. Eligibility is `isEligible()` in `lib/match.ts` (the Cedar seam) and ranking is haversine. Amazon Location is used for the coordinator map only. | Swap behind the same function signature. |
| Freshness timers (Tier 2) | Computed lazily from timestamps at match and accept time, so they need no scheduler. A 5-minute EventBridge Scheduler sweep releases expired supply holds. | n/a |
| Region | The stack runs in `ap-southeast-2` (Sydney), the AWS project's Region, so all data (tickets, images, users) is stored in Australia, not India. Nova 2 Lite is reached only through `global.amazon.nova-2-lite-v1:0` there, which can route inference to any Region. Only blurred images are sent. | `bedrockModelId` in `infra/cdk.json`. Confirm with the NGO partner. |

## Privacy controls in code

- Blur runs before anything else reads the image. If Rekognition finds nobody, the whole frame is pixelated and the ticket escalates. If blur fails, the ticket escalates and the raw image stays quarantined (1-day lifecycle) and is never shown.
- Only the blur Lambda can read `raw/` (IAM, tested in `infra/test`).
- On close: GPS is truncated to the geohash-6 centre, and the blurred image, drop-off photo, task token and code hash are removed.
- Logs go through an allowlist (`lib/log.ts`). Step Functions logs exclude execution data.
- Exact location goes to the assigned team and coordinators only (enforced in `core/volunteer.ts`, tested).
- Safeguarding tickets (child or trafficking, from the reporter or the model) never reach dispatch, even on requeue.
