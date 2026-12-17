# Test report: first AWS deployment (2026-12-17)

Stack `WinterReliefDispatch`, Sydney (ap-southeast-2), with WhatsApp in Meta Cloud API mode (Meta test number). All shelters, volunteers and supply are **[FAKE]** seed data, now in Jharkhand (Ranchi, Jamshedpur, Dhanbad).

- Web app: https://main.dppsyjf4soul3.amplifyapp.com
- API: https://5qh1cmf8xa.execute-api.ap-southeast-2.amazonaws.com/v1/

## Full test pass, top down (2026-12-18, after the coordinator tracking deploy)

| Layer | What | Result |
|---|---|---|
| White-box | Coverage over services/src and web/src/lib | 90.1% lines, 88.2% branches. Untaken rule branches found and now covered: food past its pickup window at the food check and at matching, the eligibility cut-off at `safeUntil` exactly, coordinator close/requeue errors, report intake token/location refusals, cancel of unknown reports, caretaker with no shelter |
| Integration | Whole suite with DynamoDB Local, stack tests, `cdk synth` | 418 passed, 23 skipped (live); synth exit 0; typecheck and lint clean |
| Black-box | Live API against AWS (22 tests, incl. new AT-24 reporter cancel and team position in ST-05) | 22/22 passed |
| Acceptance (citizen, live site) | Report with photo, taps, submit; status shows only Received/Assigned/Resolved; two-step cancel; Closed and photo deleted | Passed |
| Acceptance (staff, local dev) | Coordinator map with team pin and "on the way", queue, approvals listed first with count, approve | Passed |

### Defects found and fixed (in code, not yet published)

| # | Defect | Fix |
|---|---|---|
| D-1 | Report screen step 1 had no 112 button (claude.md: 112 before anything is submitted) | "Emergency? Call 112" on every step |
| D-2 | "Use Demo GPS (Kolkata)": a demo report landed outside Jharkhand, so nothing could match | Demo GPS is Ranchi, where the [FAKE] seed is |
| D-3 | Volunteer map showed made-up bed and bundle counts | Sample pins labelled [FAKE] with no counts |

### Not checked

- The service worker does not register inside the app's browser pane; `/sw.js` is served correctly, so check on a phone.
- A volunteer's real GPS sharing on a phone (covered by tests, not by hand).
- Caretaker and donor screens by hand (their API paths pass live).
- Minor: the status page prints its message twice and shows "Share my impact" on a cancelled report.

## Acceptance against claude.md, and how far we went off the loop (2026-12-17)

### Every non-negotiable rule, and where it is proven

| Rule (claude.md) | Proven by | Status |
|---|---|---|
| 112 before anything is submitted; WhatsApp's first reply leads with 112 | ST-01, AT-22 (real phone) | Accepted |
| Blur before anything reads an image; blur failure goes to a coordinator | SEC-03, ST-04 | Accepted |
| Raw image deleted; 1-day lifecycle backstop | SEC-03 (raw gone after blur), bucket config | Accepted |
| Never log images, coordinates, phone numbers or task tokens | Log scans after every live run | Accepted |
| Exact location only to the assigned team and coordinators, enforced in the API | ST-06, SEC-05 (no lat/lng to a pending volunteer) | Accepted |
| Children or trafficking go to a coordinator with helplines, never to dispatch | AT-08, D4 regression | Accepted |
| "Declined help" is a valid final state | AT-09 | Accepted |
| All shelters, volunteers and supplies are fake and labelled | AT-10 ([FAKE] Jamshedpur supply) | Accepted |
| Volunteers need coordinator approval before seeing any ticket | ST-03, SEC-05 (including revoke) | Accepted |
| Shelter transfer closes only with photo AND caretaker code | ST-05 | Accepted |
| Reporters see only Received, Assigned, Resolved | ST-04, AT-09, AT-22 | Accepted |
| A GET never changes state | ST-06 | Accepted |
| Workflow starts on submit, not on the S3 event | ST-04 | Accepted |
| LLM only extracts; code decides | AT-11 (triage has no model at all now) | Accepted |
| WhatsApp numbers stored only as a keyed hash | AT-22 (chat holds only `senderHash`), unit tests | Accepted |
| Night: no solo dispatch (two volunteers or a verified partner vehicle) | Unit tests; ST-05 runs it live only between 10 PM and 6 AM IST | Unit-proven, not seen live |
| Unclaimed reports decay at 15 minutes, go stale at 30 | Unit tests | Unit-proven, not seen live |
| Supply holds expire and release | Unit tests; hold sweeper runs live every 5 minutes | Unit-proven, not seen live |
| Food: packed or bulk, cooked time, temperature, tray photo before dispatch | Unit tests | Unit-proven, not seen live (no live donor run yet) |

15 of 19 rules are accepted on the live stack; the other 4 are covered by unit tests only. Two of those (night rule and decay) only need a live run at the right time; the food rule needs one live donor run.

### Scope drift

claude.md says: one loop only (report, triage, dedupe, match, dispatch, verify), cut food rescue first if time is short. Source-of-Truth.md put food rescue and voice notes in Tier 3, "describe in the pitch, do not build".

| Off the loop | Who asked | Size (non-blank lines in files named for it; a lower bound, since some of it lives in shared files) |
|---|---|---|
| WhatsApp front door (Meta Cloud API) | Team, decided 2026-12-17 | 554 (7%) |
| Food rescue (Tier 3) | Team | 389 (5%) |
| Hindi switch (from v3) | Team | 112 (1%) |
| Voice notes for donors (Tier 3) | Team | 97 (1%) |
| **Core loop and infrastructure** | Spec | **6811 (86%)** |

About 14% of the code, and 8 of 20 commits, went to work outside the one loop. All of it was asked for, and none of it bypasses the loop: WhatsApp reports go through the same `submitReport` (so they get dedupe), and food listings create their own food run with `createFoodRun` (never deduped). Both run in the same Step Functions workflow, so they inherit blur, Cedar matching, the night rule and verified close. The cost was test time: 2 of the 5 defects found live (D2, D5) were in the WhatsApp path.

## Security tests (2026-12-17, after the D5 deploy)

Full live suite: **20/20 passed** (14 system and acceptance + 6 security). Local: 381 passed with DynamoDB Local; typecheck, lint, build and `cdk synth` pass. Log scan of the last hour: no coordinates, phone numbers, signatures, tokens or attack strings.

| ID | Check | How | Result |
|---|---|---|---|
| SEC-01 | Webhook signature (X-Hub-Signature-256) | Live: no header, `sha1=` scheme, malformed hex, wrong length, signature from a wrong secret, valid-format signature for different bytes than sent, and a forged signature on a non-JSON body (checked before parsing): all 401. Subscription check: wrong mode and an injected challenge refused with 403 even with the right verify token. The accepting path is proven by the real-phone run (AT-22). | Pass |
| SEC-02 | S3 has no public write | Config: all four Block Public Access settings on, bucket policy not public, owner-only ACL (BucketOwnerEnforced), HTTP denied. Live: anonymous PUT and anonymous POST refused (S3 answers 400 because an unsigned request can't use the SSE-KMS bucket, so it never reaches the permission check); with a real presigned POST, a changed key and a `text/html` type are refused (403), and a 2 MB + 1 byte file is refused (400 EntityTooLarge); nothing was written; nothing can be read anonymously. | Pass |
| SEC-03 | Photo validation and blur gate | Live: a non-image uploaded as JPEG stops at blur (`BLUR_FAILED`, coordinator queue, `blurredImageUrl: null`, no raw key in the response). A real photo is blurred, the coordinator only gets a presigned `blurred/` link, the raw object is gone (HeadObject 404) and the blurred object can't be fetched without the presigned URL. | Pass |
| SEC-04 | Rate limiting and spam throttling | Config: WAF web ACL on the API stage: `report-rate-limit` (2000 requests / 5 min / IP on `/v1/reports`, block) plus AWS Common and Known Bad Inputs rule sets. Live: a Log4j-style header is blocked by WAF (403) while a normal request passes; a replayed report returns the same report and creates nothing; reusing a report id with another status token is refused (409). WhatsApp: 30 messages an hour per sender, unit-tested (can't be sent live without Meta's signature). The 2000-request limit was not tripped live on purpose: it would block this network's IP, including your phone and browser, for several minutes. | Pass (limit configured, not tripped) |
| SEC-05 | Status gate (pending vs approved) | Live: a pending volunteer gets 403 `NOT_APPROVED` on the ticket list, on a ticket by id (no lat/lng in the error) and on accept; approval opens the list; revoking closes it again. A pending donor can't upload or list (403 `NOT_APPROVED`), and a donor account never gets volunteer tickets. The verified-only night rule is unit-tested; live it only applies 10 PM to 6 AM IST. | Pass |

**Finding (low):** the public `/v1/whatsapp/webhook` has no WAF rate rule (only `/v1/reports` does). Unsigned floods are refused in about 20 ms each, but they still cost Lambda calls. Suggested fix: a generous rate rule for `/v1/whatsapp`, since Meta delivers from a small set of IPs.

## Retest after the Aashray v3 changes (commit 6cfd052, redeployed 2026-12-17)

| Suite | Result |
|---|---|
| Live system and acceptance tests | 12/12 regression passed, plus new AT-11 and AT-12 passed |
| `npm test` (DynamoDB Local up) | 380 passed, 13 skipped |
| Typecheck, lint, build, `cdk synth` | Pass |
| Log scan (last 4 h, every stack log group) | No coordinates or phone numbers. Two pattern hits were X-Ray trace ids. |
| Live web app | New bundle served (tap questions, हिन्दी switch) |

## Result (first deployment)

| Suite | Result |
|---|---|
| Live system and acceptance tests (`services/test/live`, `LIVE=1`) | 12 passed |
| Unit and integration, DynamoDB Local included (`npm test`) | 377 passed, 13 skipped (the live suite, and a "DynamoDB Local not running" note) |
| Typecheck, lint, build, `cdk synth` | Pass |

Run the live suite again with:

```bash
LIVE=1 AWS_PROFILE=raahatsetu AWS_REGION=ap-southeast-2 npx vitest run services/test/live
```

It creates [FAKE] Cognito users with random passwords that are never printed, deletes them afterwards, and closes every ticket it opens.

## Live tests

| ID | Checks | Result |
|---|---|---|
| ST-01 | Public config gives 112 and is never cached | Pass |
| ST-02 | Staff routes return 401 without a login and 403 for the wrong role | Pass |
| ST-03 | A volunteer sees no tickets until a coordinator approves them | Pass (after D1) |
| ST-04 | Report flow: presigned upload, submit, workflow blur, coordinator sees only the blurred copy, reporter sees only Received | Pass |
| ST-05 | Volunteer accepts (the night rule applies when it's night), caretaker code (a wrong code is refused), drop-off photo, close, reporter sees Resolved | Pass |
| ST-06 | A GET never changes state; the map needs a viewport; no taskToken, rawImageKey or handoff fields | Pass |
| ST-07 | Malformed JSON, a wrong status token and a bad report id are refused | Pass |
| AT-08 | A child concern goes to the P0 queue with helplines, never to volunteers, and can't be requeued | Pass (after D4) |
| AT-09 | "Declined" is a valid final state; the reporter sees no outcome detail | Pass |
| AT-10 | A Jamshedpur report is matched to Jamshedpur supply | Pass |
| ST-20 | The WhatsApp webhook refuses a wrong verify token, unsigned messages and forged signatures | Pass |
| ST-21 | The WhatsApp webhook answers Meta's subscription check | Pass (after D2) |
| AT-11 | v3 taps: a photo with nobody in shot is still dispatched; urgency 3 from no cover + wet clothes; headcount and landmark come from the taps | Pass |
| AT-12 | Invalid taps (99 people) are refused with 400 before anything is created | Pass |
| AT-22 | Real phone, WhatsApp end to end (16:36–16:38 IST): greeting with 112, photo saved, location pin, ticket created, blurred (KMS-encrypted copy kept, raw deleted), no person in shot and no taps so it went to the P2 coordinator queue (`NO_PERSON_DETECTED`), events REPORT_SUBMITTED then NO_PERSON_DETECTED | Pass (by hand) |

Other checks, run by hand:

- **Logs:** no CloudWatch log group held coordinates or phone numbers.
- **Web app:** the report screen shows 112 before anything else, and the staff sign-in page loads.

## Defects

| # | Severity | Defect | Fix | Regression test |
|---|---|---|---|---|
| D1 | Blocker | Coordinators couldn't approve anyone. The DynamoDB condition compared two comparisons, which DynamoDB rejects. The in-memory repo hid it. | Build the condition in code | DynamoDB Local: approval, and donor and volunteer records never turning into each other |
| D2 | High | The WhatsApp webhook returned 502 until every secret field was filled in, so Meta's verification step couldn't run first | Require only the generated `verifyToken`. An empty app secret still rejects every POST. | `whatsappCloud.test.ts` |
| D3 | High | The web URL showed Amplify's placeholder page, because `cdk deploy` doesn't publish the PWA | Built and uploaded the PWA (Gotcha added) | Checked by hand |
| D4 | High | A child-concern report whose photo showed no person was queued P2 instead of P0 | `escalate()` forces P0 for every safeguarding ticket | `flow.test.ts` (fails without the fix) |
| D5 | High | Real WhatsApp test: after the greeting, any citizen message that wasn't a photo, pin, STATUS or CHILD got no reply. A shared location that arrived as an unreadable type (likely live location, which the Cloud API delivers as `unsupported`) left the reporter in silence. | Always reply with the next missing step; unreadable messages get "send your current location, not live location". Only the message type word is logged. | `whatsapp.test.ts` |

## Not tested, or not passing

- **Bedrock triage:** removed (v3 tap triage), so nothing to test. Bedrock now only reads donor voice-note transcripts, which need real WhatsApp messages.
- **Service worker:** wouldn't register in the embedded test browser. The server sends `sw.js` correctly; check it once in Chrome. Offline reports use IndexedDB, not the service worker.
- **WhatsApp messages (real phone, 16:27–16:34 IST):** Meta to AWS works (signature checks pass) and AWS to WhatsApp works (greeting and photo replies delivered). A photo was downloaded and saved. The first location attempts never registered (typed text and an unreadable share, D5); a pin sent with 📎 > Location then created the ticket (AT-22). Not tested yet: STATUS, CHILD, and donor voice notes.
- **Hindi text:** checked on screen in the browser; not reviewed by a native speaker.
- **Staff screens:** the volunteer, coordinator and caretaker screens were covered through the API, not clicked through in a browser.
- **Night rule:** runs in ST-05 only when the test happens between 10 PM and 6 AM IST. Unit tests cover it either way.
