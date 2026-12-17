Build order
1. Skeleton and ticket table. One DynamoDB table with ticketId, status, lat/lng, imageKey, headcount, urgency, assignedTo, taskToken. Add one POST /report Lambda that creates the ticket in received.
2. Upload. The PWA captures a photo and GPS, gets a presigned POST, and uploads to raw/. Skip the lastModified check and WAF tuning for now.
3. Blur. Rekognition DetectFaces, Lambda blurs, re-encodes, writes the blurred copy, and deletes the raw one. Test with three or four fake photos, including one it should miss, so you know the failure mode.
4. Triage. Bedrock reads the blurred image only and returns JSON. Validate it against a schema, clamp headcount and urgency, and save them. If it fails, set escalated and stop. That's your only error path for now.
5. Match. Hardcode 3 shelters in a Supply table with bedsAvailable. Filter with a plain if (beds > 0), rank with a haversine distance in code, and hold with one conditional write. Swap in Cedar and Location Service later; the interface stays the same.
6. Accept. Step Functions waits on a task token stored on the ticket. Notify one hardcoded volunteer through an in-app list or polling, not SNS. POST /accept does the conditional matching → assigned update and calls SendTaskSuccess.
7. OTP close. Generate a 6-digit code on assignment and show it to the caretaker view. The volunteer enters it, and the ticket goes to helped.
8. Status page. The reporter sees Received, Assigned, or Resolved, with the 112 line.



Winter Relief Dispatch: Source of Truth (Hackathon Edition)
One consolidated spec. Where earlier notes contradicted each other, the decision is made here and logged in section 15. All demo data is fake.
Updated 17 Dec 2026 to match what was built. Changed rules are marked "(changed)". Section 17 records what was built, why, and how each tradeoff was handled. architecture.md has the technical detail.
1. Purpose and non-goals
A coordination layer for NGOs and volunteers during cold waves. It connects people who report someone in need with nearby volunteers, shelters and supplies.
* It is not an emergency service. The report flow always shows 112 (India’s emergency number).
* It forces help on no one. A person can decline, and “not found” and “declined” are normal outcomes.
* It never lets a report be used to track a person. Reporters see status only, never volunteer or victim location.
2. Hackathon scope
The most likely way to fail a demo is a broken happy path, not a missing edge case. Build in this order and do not start a tier until the one above works end to end.
Tier 1: must work live
1. Report: PWA page, photo plus GPS, idempotent submit.
2. Blur: Rekognition face and person detection, Lambda blur and re-encode, explicit delete of the raw image.
3. Triage (changed): the reporter taps what they see (people count, no cover, wet clothes, elderly, not responding, landmark). Fixed rules in code set route and urgency. No model reads the report photo.
4. Dedupe: geohash lookup including neighbouring cells, with a lock item.
5. Match: shelter and blanket supply, filtered by Cedar, ranked by Location Service, held by a conditional write.
6. Dispatch: SNS or push alert, single accept (day) and the two-person night rule (see section 8).
7. Close: OTP close for shelter handoff, drop-off photo check, coordinator manual close as fallback.
8. Reporter status: Received, Assigned, Resolved.
Tier 2: only if Tier 1 is solid
* Freshness decay timers (15 and 30 minutes).
* Hold-expiry timer (20 minutes) with re-queue.
* Wave-based dispatch (closest 5, wait 90 seconds, next 10).
* Buddy teams (pre-paired volunteers).
* Split coordinator queues (P0 and P2).
* Bed slot sharding.
Tier 3: describe in the pitch, do not build
* Offline-verifiable QR handoff.
* Web Push plus WebSocket as primary alerts (fall back to SNS or push-only demo).
* Food rescue (cut first), then voice notes. (changed: both built, see section 17)
* Gallery-photo bypass check beyond the simple client check.
* Real SMS to Indian numbers (DLT registration takes days; demo with push or a mocked SMS).
3. Architecture at a glance
Layer	Choice
Client	PWA on Amplify (no install, one codebase)
Edge	API Gateway behind WAF
Orchestration	Step Functions with task tokens
Image	S3, Rekognition (DetectFaces, DetectLabels Person/Head), Lambda blur
Extraction	Bedrock Nova, only for donor voice-note transcripts (extracts only; rules decide). Report triage uses no model (changed)
Front door	WhatsApp (Meta Cloud API webhook on API Gateway) for citizens and donors; the PWA for everyone else (changed)
State	DynamoDB
Timers	EventBridge Scheduler
Policy	Cedar
Ranking	Location Service
Alerts	SNS (SMS), Web Push, WebSocket
Auth	Cognito
Serverless AWS only. No servers to run.
4. End-to-end flow
4.1 Report
1. The PWA collects a photo, GPS, and a client-generated UUID idempotency key (one per capture).
2. A pending ticket is created and stores GPS. The photo is uploaded to S3 under the raw/ prefix.
3. Submit starts a Step Functions execution.
4. The reporter sees the report screen with 112 shown for emergencies, especially if someone is unresponsive or a child is involved.
Upload rules
* Use an S3 presigned POST (FormData to the bucket URL), not a presigned PUT. Only POST policies enforce content-length-range (for example, max 2 MB).
* Rate-limit the presigned-URL endpoint in WAF. Keep thresholds generous: Indian mobile carriers use CGNAT, so many real users share one IP, and a tight IP limit blocks reporters during a surge.
* Camera hint: <input type="file" accept="image/*" capture="environment">. This is a hint only. On selection, read lastModified and reject files older than 5 minutes. Treat this as friction, not a control.
* Capture time: record capturedAt as a delta from a server time sync (the Date header from /config or the presigned-URL response). Clamp any future timestamp to server now on ingest. Include the capture timestamp in the signed payload.
* Server-side rate limit per install-scoped random ID and per geohash. Do not use device fingerprinting (it is itself a privacy problem under data protection law).
4.2 Triage
1. Rekognition runs DetectFaces and DetectLabels (Person, Head).
2. Lambda blurs the union of face boxes and full-person or head-region boxes, then re-encodes the image so EXIF (GPS, device data) does not survive.
3. The raw image is deleted explicitly in code immediately after the blurred copy is written. Lifecycle rules are only a backstop.
4. (changed) No model reads the photo. The reporter's taps are validated at the API (people 1 to 20, yes/no flags, landmark of at most 120 characters, letters, digits and light punctuation only). An invalid set is rejected with 400 and creates nothing.
5. Code decides priority and routing:
   * Child concern flag: P0 safeguarding queue with helplines, never volunteer dispatch.
   * Not responding or injured: P0 medical queue (the screen repeats the 112 call).
   * Urgency = 1 plus one for each of no cover, wet clothes and an elderly person, at most 3.
   * No taps (a WhatsApp report): one person, urgency 1, confidence starts at medium instead of high.
   * If Rekognition finds nobody: with taps, the whole frame is blurred and the run goes ahead (the screen asks for surroundings, not faces); without taps, a coordinator decides.
6. If anything fails, the ticket goes to a coordinator (P2 queue). Raw images are never shown to anyone.
4.3 Dedupe
* Geohash lookup in DynamoDB, including the 8 neighbouring cells, so reports just across a cell edge still merge.
* A lock item prevents simultaneous reports from creating duplicates. The lock stores an expiry timestamp, and the condition expression checks it. Do not rely on DynamoDB TTL deletion, which can lag by up to 48 hours.
* Dedupe is handled silently on the backend. A duplicate report boosts the ticket’s priority. The reporter is not told about other reports (see section 7).
4.4 Freshness (Tier 2)
* EventBridge Scheduler lowers confidence at 15 minutes and marks the ticket stale at 30 minutes.
* Age counts from capture time, so an old offline report can arrive already stale.
* Scheduler is at-least-once, so handlers are idempotent (version check), and schedules are deleted when the ticket moves on.
4.5 Match
1. Cedar policies filter supply.
2. Location Service ranks what remains.
3. A conditional write holds the item.
4. Each supply item carries a lastConfirmed timestamp. Shelters rarely update bed counts at 2 am, so before dispatch the system pings or calls to confirm the shelter still has the bed.
5. Bed sharding (Tier 2): create individual bed slot items (or sharded counters) rather than one item with bedsAvailable: 20. Matchers pick a random starting offset so they do not all fight over slot 1.
4.6 Dispatch
* Alerts go to volunteers. Never broadcast to everyone.
* Tier 2 wave dispatch: notify the closest 5, wait 90 seconds, expand to the next 10.
* The raw taskToken is never placed in a notification. It is stored on the Ticket record. On POST /accept, a conditional UpdateItem (status = matching) transitions the ticket atomically, sets assignedTo, and returns the stored token so the Lambda calls SendTaskSuccess exactly once.
* Volunteers have an activeTicketId attribute, set by conditional write on accept, so one volunteer cannot hold two tickets.
* Night rule: see section 8.
4.7 Close
* Drop-off photo check, plus caretaker OTP (6-digit, server-generated) or a server-signed QR for shelter transfers.
* If the caretaker cannot confirm, the coordinator closes manually with a recorded reason.
5. Ticket states
The API maps every internal state to exactly three reporter states. No other reporter state exists.
Internal state	Reporter sees
received, triaged, matching, stale, escalated	Received
pending_second_accept, assigned, en_route, awaiting_handoff	Assigned
helped, declined, not_found, closed_by_coordinator	Resolved
Note: pending_second_accept is new. It is the night-rule state between the first and second volunteer accept. Until the second accept, the reporter still sees Received (see the rule below), so it is mapped to Received in the API.
Correction to the table above: pending_second_accept maps to Received, not Assigned, because nothing is assigned until the rule is satisfied.
Reporter copy varies, states do not. Under Received the text changes with internal state:
* Default: “Report logged. If others nearby have already reported, your update boosts priority.”
* When escalated or stale for a long time: “Still looking for help. If anyone is in danger, call 112.”
6. Data model
Table	Key fields
Tickets	ticketId, status, geohash, headcount, urgency, landmarks, capturedAt, assignedTo, taskToken, version, idempotencyKey
Volunteers	volunteerId, verified, role, activeTicketId, buddyTeamId (Tier 2)
Supply	itemId, type, geohash, lastConfirmed, hold state (slots if sharded)
Locks	geohash, expiresAt
Events	ticketId, timestamp, actorRole, actorPseudoId, fromState, toState, reasonCode
Events schema is fixed. Only those fields. Never raw ticket payloads or exact coordinates. actorPseudoId is a pseudonymous ID so a coordinator’s manual closures can be audited without storing real identities in the log.
7. Privacy and retention
* Blur, then delete. The raw image is deleted in code right after blur succeeds.
* Raw backstop: S3 raw/ prefix with a 1-day lifecycle rule. Lifecycle expiry is not precise (objects can linger a day or two past eligibility), so it is only a backstop.
* If blur fails: the raw image stays quarantined for at most 24 hours, shown to no one, and the ticket is handled with GPS and any reporter text only.
* Blurred image: purged when the ticket reaches a terminal state, or at 24 hours maximum.
* GPS: exact coordinates are truncated to geohash-6 (about 1.2 km) when the ticket reaches a terminal state.
* No raw ticket payloads in logs or events.
* Status for reporters only. Nobody can use the app to find where a person is.
* Dedupe is silent: reporters are never told that someone nearby also reported, because that leaks information.
* Consent from the photographed person is unresolved. Get qualified advice on India’s data protection rules before any real use.
8. Night rule and dispatch safety
* At night a ticket is assigned only when two volunteers accept, or one verified partner vehicle accepts.
* Flow: first accept moves the ticket to pending_second_accept. The second accept (conditional write) moves it to assigned. If the second accept does not arrive in time, the first volunteer is released and the ticket re-queues.
* Buddy teams (Tier 2): volunteers pre-pair at shift start in Cognito and DynamoDB. A verified pair dispatches immediately as one unit with one atomic accept.
* No team in time: escalate to the coordinator. Never relax the two-person rule automatically.
* Volunteer vetting: only verified volunteers can accept night tickets. For the hackathon, mark vetting as a verified flag and state the real process (ID check, NGO sponsor) in the pitch.
* Hold expiry (Tier 2): on assignment, schedule a 20-minute no-movement timer. It releases the bed hold and re-queues the ticket. The handler is idempotent with a version check, and the schedule is deleted if the ticket progresses.
9. Coordinator queues
* P0 Safety and child escalations: immediate audible and SMS alerts.
* P2 Ops and tech fallbacks: AI retries, manual overrides, failed triage.
* For Tier 1, one queue is fine. Split in Tier 2.
* The reporter must never be left silently on “Received” if no coordinator responds. The copy change in section 5 covers this.
10. Notifications
* Primary for active volunteers: Web Push (Android and desktop) plus in-app sound alerts over WebSocket.
* SMS is a fallback wake-up ping only.
* iOS PWA push and background support is weaker.
* SNS SMS to Indian numbers needs DLT registration of sender ID and templates, which takes days. For the demo, use push or a mocked SMS.
11. Abuse and fraud
* Fake reports and fake food proof are reduced, not prevented.
* Controls: idempotency keys, per-ID and per-geohash rate limits, capture-time checks, server-side clamping, coordinator review of anomalies.
* Offline QR (Tier 3): a static shelter badge can be photographed and replayed, and offline verification cannot be revoked. If ever built, tag those closures as lower assurance in the record.
12. Failure handling
Failure	Response
No team in time (likely at night)	Escalate to coordinator. Never relax the two-person rule.
Caretaker cannot confirm	Coordinator closes manually with a recorded reason.
Rekognition unavailable	Manual triage. Raw images are not shown. (changed: report triage no longer depends on Bedrock, so a model outage only affects donor voice notes)
Reporter offline	Report queues on the phone. Age counts from capture time, so it may arrive stale.
Shelter data stale	Confirm before dispatch using lastConfirmed.
Duplicate timer or accept race	Idempotent handlers with version checks.
13. Tradeoffs
Decision	What we gain	What it costs
PWA, not native	No install, one codebase	Weaker push and background support on iOS
Serverless AWS only	Little to operate, fits the rules	Lock-in, more services to wire, regional gaps
Blur, then delete photos	Less exposure of vulnerable people	Little evidence for disputes; blur can miss faces
LLM extracts, code decides	Predictable, testable decisions	Rules miss unusual cases
Reporter taps instead of a vision model (changed)	Works on any phone, no model cost or latency, no photo sent to a model, reporters see what drives urgency	Depends on the reporter's honesty and attention; a reporter who ticks nothing gets urgency 1
Geohash dedupe	Cheap and simple	Can merge different people or split one
Two-person or partner vehicle at night	Safer for volunteers and the person	Fewer runs when the cold is worst
OTP or QR handoff	A photo alone cannot fake a transfer	Depends on a caretaker with a working phone
Packed-tray and temperature proof (food rescue)	Stops obviously unfit listings	More work for caterers; proof can be faked
15/30 minute decay	Fewer wasted trips	A person still there may be dropped
Status only for reporters	Nobody can use reports to track a person	Reporters may feel ignored or report again
SMS alerts	Works without the app open	Cost, delay, DLT registration rules in India
Wave dispatch	Less alert fatigue, fewer collisions	Slower first response by up to 90 seconds
Buddy teams	Fast night dispatch	Needs shift-start pairing
14. Known limits and open questions
Known limits
* Fake reports and fake food proof are reduced, not prevented.
* A temperature photo and a timer do not prove food is safe. Check it at pickup.
* Consent from the photographed person is unresolved.
* Blur can miss faces or people in unusual poses.
* Client-side checks (lastModified, device clock) are easy to bypass.
Open questions
* Who provides transport to shelters when no partner vehicle is free?
* Which NGO staffs the coordinator role overnight? This is the most important one. Without an answer, escalated tickets have no one behind them.
* What pickup window should ready food have (3 h placeholder)? Cooked time and temperature were dropped (17 Dec); confirm with partner NGOs whether that is acceptable.
* How long are blurred images and location records kept? (Proposed answers are in section 7; confirm with the NGO partner.)
* How are volunteers vetted in a real pilot?
15. Decisions made (contradictions resolved)
Conflict in earlier notes	Decision
Night rule needs two accepts, but the accept flow did one transition	Added pending_second_accept state and a two-step conditional write.
“Someone nearby has already reported” vs strict three-state mapping	Strict mapping wins. Dedupe is silent. Copy under Received is generic.
Photos deleted after blur vs purged on close vs 1-day raw/ lifecycle	Raw deleted in code after blur; lifecycle is a backstop; blurred copy purged on close or 24 h; failed-blur raw quarantined for max 24 h.
Cut-off geohash-6 sentence	Truncate on terminal state.
IP rate limits vs CGNAT	Generous IP limits plus per-install-ID and per-geohash limits. No fingerprinting.
Audit log with no actor	Added pseudonymous actorPseudoId.
Reporter left on “Received” with no help	Same three states, but copy changes and shows 112.
Handoff code: 4 digits (claude.md) vs 6 (this spec)	6 digits, 5 attempts, in config (handoffCodeDigits).
Separate Locks table vs four tables	Lock items live in the Tickets table.
Model triage (this spec) vs reporter taps (Aashray v3)	Taps and fixed rules. Photo stays required for the blur and dedupe evidence.
Food rescue "cut first" vs team request	Built, behind the same pipeline, with placeholder safety limits.
16. Suggested build order (hackathon)
1. Day 1: report form, S3 presigned POST, ticket table, Step Functions skeleton.
2. Blur Lambda and Bedrock extraction with schema validation.
3. Dedupe with neighbour cells, then supply matching and conditional hold.
4. Accept flow with stored taskToken, then the night two-accept rule.
5. OTP close and coordinator manual close.
6. Reporter status page with the three states and 112.
7. Rehearse the demo with fake data. Only then touch Tier 2.
Demo script (3 minutes)
Report a photo and tap what you see (switch to हिन्दी to show the Hindi page), show the blurred result, show the headcount and urgency the rules set, show a shelter match, simulate a night dispatch with two accepts, close with an OTP, and show the reporter seeing Received then Assigned then Resolved.

17. What was built, why, and how the tradeoffs were handled (17 Dec 2026)
Deployed as the CDK stack WinterReliefDispatch in ap-southeast-2 (Sydney). Branch feat/food-rescue on GitHub. Test results are in TEST-REPORT.md.

17.1 What was built
Area	Built	Why
Tier 1 loop	Report, blur, triage, dedupe, match, dispatch, close, reporter status	The demo's happy path, end to end on AWS
Tier 2	Freshness decay (computed from timestamps), hold-expiry sweep, wave dispatch (5, then 10 after 90 s), 20-minute no-movement timer, buddy teams, P0/P2 queues, bed sharding, Cedar on Verified Permissions, road-time ranking on Amazon Location	Tier 1 was solid, so Tier 2 safety and scale features went in
Food rescue (changed 17 Dec)	Donors (coordinator-approved) list packed meals or bulk vessels with a tray photo, now or booked ahead (ready at). Cooked time and temperature were dropped to keep listing quick: the volunteer judges the food at pickup, and ready food not matched to a volunteer within 3 h is not sent (checked at matching, not at actual pickup). Bulk needs a car or van. Delivery closes only with the meal point's code and a drop-off photo	The team asked for it; it reuses the same workflow, so it added little risk
WhatsApp front door	Citizens send a photo and a location pin (CHILD flags a child, STATUS checks progress). Donors send a voice note in Hindi or English; Groq Whisper transcribes it (the AWS organization blocks Transcribe) and Bedrock extracts the listing, code validates it. Meta Cloud API webhook with signature check	Most people in Jharkhand already use WhatsApp; no app to open or install
Jharkhand focus	Fake seed shelters, blanket depots and meal points in Ranchi, Jamshedpur and Dhanbad; coordinator map centred on Ranchi	The pilot region
From Aashray v3	Reporter taps with rule-based urgency; English/हिन्दी switch on citizen pages; donor proof of delivery	The parts v3 did better than this spec (17.3)

17.2 Tradeoffs and how we handled them
Tradeoff	How it was handled
Speed vs privacy	Privacy rules were never cut: blur before any read, raw image deleted in code, exact location only to the assigned team and coordinators, enforced in the API and covered by tests. Logs go through an allowlist (no coordinates, phone numbers, images or task tokens).
WhatsApp photos reach Meta before our blur	Accepted by the team on 17 Dec 2026 as the price of the WhatsApp front door. Nothing of ours reads a photo before blur. Phone numbers are stored only as keyed hashes.
Meta Cloud API vs AWS End User Messaging Social	Business verification takes weeks, so the demo uses Meta's test number through a webhook on API Gateway and Lambda. The token lives only in Secrets Manager, typed by a person. The Social path stays in the code for later.
Model triage vs reporter taps	Taps won (see 17.3). Cost: urgency depends on the reporter. A coordinator can still re-triage any ticket by hand.
Taps vs photo with nobody in shot	The report screen now asks for the surroundings, not faces. With taps, an empty photo is not suspicious, so it is whole-frame blurred and dispatched. Without taps (WhatsApp) it still goes to a coordinator.
WhatsApp updates after 24 hours	Free-form replies work only within 24 hours of the user's last message. Pushed Assigned/Resolved messages need Meta-approved templates, which were not built; citizens type STATUS.
Data residency	The AWS account's Region is Sydney, so data is stored in Australia, not India. Bedrock is reached through a global inference profile. Confirm with the NGO partner before any real use.
Night safety vs speed	The two-person rule is never relaxed automatically. Buddy teams make night dispatch fast; a missing second accept escalates to a coordinator.
Food safety	Limits are placeholders in config (240 minutes, 60 °C hot, 5 °C cold) until checked against official guidance. The volunteer still checks food at pickup.
SMS	Not sent. India's DLT registration takes days. Coordinator alerts go by SNS email; volunteers see runs in the app.
Seed data	Fake and labelled [FAKE]. Seed is written on stack creation only; a reseed script updates a live stack.

17.3 Aashray v3: what we took and what we did not
Took	Why
Reporter taps, rule-based urgency	Faster and cheaper than a vision model, works when the photo shows no person, and the rule is explainable to a coordinator
Hindi toggle	Most reporters in Jharkhand read Hindi first. Static text, no translation service, choice kept on the phone
Donor proof of delivery	Donors see the time the meal point confirmed delivery with its one-time code, never where it went or who carried it. v3's mock OTP was not needed: food delivery already closes with a real server-generated code
"Photograph the surroundings, not faces"	Better for the dignity of the person photographed
Did not take	Why
Points, leaderboards, share cards	Gamifying people in distress is a dignity risk, and outside the one loop
Wedding surplus slots, trusted reporter role, rebrand	Outside the loop for a 3-day build; the trusted role would weaken the "approval before tickets" rule
Optional photo	The photo is the only evidence a coordinator gets and drives dedupe and blur checks

17.4 Defects found in system testing (all fixed and retested)
D1 Coordinator approve failed (invalid DynamoDB condition). D2 WhatsApp webhook failed while Meta's token was not yet filled in. D3 Amplify served its placeholder page after deploy. D4 A child-concern report with nobody in the photo went to P2 instead of P0; escalation now decides P0 itself.

17.5 Food made simpler, plus ready-at booking (17 Dec 2026)
* The team made food rescue the main pitch (party and wedding surplus) and asked for less friction: cooked time and temperature are gone from the website, WhatsApp and the Cedar policy. Tradeoff: the app can no longer refuse food by age or temperature at intake; the volunteer judges it at pickup, and ready food not matched within 3 h (placeholder) is never dispatched; once a volunteer accepts, pickup time is not checked.
* Ready-at booking: a caterer books a pickup 15 min to 24 h ahead. Coordinators see it on the map; volunteers see nothing until the donor taps Food ready with the tray photo (the tray-photo rule is kept). Unmarked bookings close by timer and their photo is deleted. Holding meal point space at booking and booking by WhatsApp were added overnight (17.7).

* Voice notes: the AWS organization's SCP denies Amazon Transcribe in every region for this account. The team chose a free external transcriber: Groq's hosted open Whisper. Tradeoff: donor recordings now go to a non-AWS company (recorded as an exception in claude.md); the alternative, Whisper inside a Lambda, avoided that but meant big containers, slow cold starts and weaker Hindi.

17.7 Overnight build (17 Dec 2026)
* Stock counts come from the NGOs: a shelter caretaker sets its own free beds and meal point portions and whether it is open tonight; coordinators correct any item (blanket depots). Before this, counts were fixed seed data and the coordinator's steppers changed only the screen. Runs already holding stock keep it; the count is "free now". Sharded shelters are set in one transaction.
* A booking now holds meal point space until its deadline, picked by the same ranking as matching. Tradeoff: at Food ready the hold is released and matching takes the best place again, so another run could take it in that moment; holding straight through would need the match step to adopt an existing hold.
* Booking over WhatsApp: "das baje raat" in a voice note books for 22:00 IST. The model only gives a clock time; code decides the date and the bounds, and never guesses a time it cannot read. The tray photo is sent when packed and marks it ready.
* A number that chatted as a citizen becomes a donor chat as soon as it is linked; the webhook has its own WAF rate rule.
* Not built: new food destinations from citizen reports (each needs a caretaker account for the handoff code), and geocoding typed place names (donors send a pin or name a past pickup point).

17.8 Coordinator tracking, heatmap and cancel (18 Dec 2026)
* Teams on the map: from "On my way" until the run closes, the volunteer's phone sends its position about every 30 s (the screen says so; a refused location permission does not stop the run). Only coordinators see it, only the current team's, and it is deleted when the ticket closes. Never logged. Tradeoff: a volunteer's live position is personal data; it exists only during a run.
* Heatmap: open reports in the coordinator's viewport, weighted by headcount. Not built: a history heatmap (closed tickets are not indexed by area; it would need a new index).
* Reporters can cancel their own report before any volunteer accepts. Not for safeguarding cases, and not when others reported the same person (that would close their reports too). After a volunteer accepts, only a coordinator can close it.
* The frontend's made-up content went: the points leaderboard (rejected in 17.3), "412 blankets" stats, a delivered message on every Resolved report (it covers declined and cancelled too), and fake volunteers for signed-out visitors. Blanket and meal donations are labelled a demo: nothing is sent. The citizen shelter list is labelled [FAKE] sample data.

17.6 Still open
* The Groq API key must be typed into its Secrets Manager secret by a person (output GroqSecretName). Until then voice notes get the "list on the website" reply.
* Meta's test number replies only to numbers on its allowed recipient list (error 131030): add each test number in Meta's API Setup, or move to a registered business number.
* Real WhatsApp messages need the Meta access token and app secret typed into Secrets Manager and the webhook set in Meta's dashboard.
* The Hindi text needs review by a native speaker. Staff screens are English only.
* Consent of the photographed person, coordinator staffing overnight, and volunteer vetting (section 14) are unchanged.

