Claude.md
Winter Relief Dispatch
PWA that turns a citizen's report of someone sleeping outside into a verified volunteer run (shelter bed, blanket bundle or surplus food). A coordination layer for NGOs and volunteers. 3-day hackathon build.
One loop only: report → triage → dedupe → match → dispatch → verify. If a task falls outside it, ask first. If time is short, cut food rescue first.
Stack: AWS everywhere (IMPORTANT)
Every hosted service must be an AWS service. No Firebase, Supabase, Vercel, Twilio, Google Maps or non-AWS AI APIs. Open-source libraries in our code are fine. If AWS has no fit, ask first.
Job	Use
Frontend hosting and CI/CD	Amplify Hosting (web/: React, Vite, TypeScript, vite-plugin-pwa)
Infrastructure	AWS CDK in infra/; never create resources by hand
Compute	Lambda in services/ (TypeScript, Powertools for AWS Lambda)
API, live updates	API Gateway (REST and WebSocket), DynamoDB Streams
Auth	Cognito
Abuse protection	AWS WAF on the public report API
Images and voice	S3 with presigned uploads, KMS encryption
AI	Bedrock (Nova, Guardrails), Rekognition, Translate; donor voice notes via Groq (exception below)
Workflow and timers	Step Functions, EventBridge Scheduler
Data	DynamoDB
Rules	Verified Permissions (Cedar)
Maps and routing	Amazon Location Service (rendered with MapLibre GL)
Alerts	SNS
WhatsApp front door	AWS End User Messaging Social, or (decided 2026-12-17, for the demo on Meta's test number) Meta's Cloud API webhook on API Gateway + Lambda, token in Secrets Manager
Config and secrets	SSM Parameter Store, Secrets Manager
Monitoring and audit	CloudWatch (including RUM), X-Ray, CloudTrail
Give each Lambda its own least-privilege IAM role.
Commands
Use npm workspaces. Create these scripts when scaffolding.
* npm run typecheck
* npm test (Vitest); single file: npm test -- path/to/file
* npm run lint
* npm run build
* npx cdk synth and npx cdk diff (in infra/)
Workflow
* For changes touching more than one file, plan first.
* Before saying a task is done, run typecheck, tests and lint, and show the output. For infra changes, also run cdk synth.
* YOU MUST ask before cdk deploy, cdk destroy or anything that sends a real SMS.
* Check model IDs and AWS API parameters against current AWS docs. Do not rely on memory.
Privacy and safety (IMPORTANT, never trade these for speed)
* Blur faces before anything else reads an image. Bedrock and users only ever get the blurred copy (Bedrock reads only donor voice-note transcripts now; report triage is rules over the reporter's taps). If blurring fails, stop and send the ticket to a coordinator.
* Accepted exception (decided 2026-12-17): WhatsApp photos pass through Meta's servers before we can blur them. Nothing of ours reads them before blur.
* Accepted exception (decided 2026-12-17): the AWS organization's SCP blocks Amazon Transcribe in this account, so donor voice notes go to Groq's hosted open Whisper (`whisper-large-v3`, free tier). The recording is sent to Groq, then deleted from S3 at once. Only donor voice notes, never photos or reports. Back to Transcribe if the SCP is lifted.
* Delete the raw image when the ticket closes. An S3 lifecycle rule (1 day) is the backstop.
* Never log images, exact coordinates, phone numbers or task tokens.
* WhatsApp numbers are stored only as a keyed hash (donors' `phoneHash`, chat `senderHash`). Voice notes and transcripts are deleted as soon as they are read.
* Exact location goes only to the assigned volunteer and coordinators. Enforce this in the API, not the UI. The live map is for coordinators only.
* Reports involving children or suspected trafficking go to a coordinator with official helpline details, never to volunteer dispatch.
* "Declined help" is a valid final ticket state. Never design a flow that forces help on anyone.
* All shelters, volunteers and supplies are fake seed data, labelled as such.
Dispatch rules (IMPORTANT, enforce server-side, cover each with a test)
* Night (10 PM to 6 AM IST): no solo dispatch. A run needs two accepted volunteers or a verified NGO partner vehicle. This includes runs that would end after 10 PM.
* Volunteers need coordinator approval before they see any ticket.
* A shelter transfer closes only with the volunteer's photo AND the caretaker confirming a 4-digit OTP or QR code. Codes are server-generated, single-use, expiring, stored hashed, with limited attempts.
* Food listings declare packed or bulk_vessels (no cooked time or temperature, decided 2026-12-17: the volunteer judges the food at pickup). Ready food not matched to a volunteer within the pickup window (placeholder 3 h) is not dispatched; the cutoff is checked at the food check and at matching, not at actual pickup. No dispatch without a photo of the packed trays.
* A booking ("ready at", 15 min to 24 h ahead) dispatches nothing until the donor marks it ready with the tray photo; the window starts then. Unmarked bookings close by timer (BOOKING_EXPIRED) and their photo is deleted.
* Unclaimed reports lose one confidence level at 15 minutes and go stale at 30 unless confirmed. Stale tickets are not dispatched. A confirmation resets the clock.
* Supply holds expire and release if the team drops out.
* Reporters see only Received, Assigned, Resolved. No map, pin, volunteer identity or outcome detail, in the UI or the API response.
* The report screen shows an emergency call button (112) before anything else is submitted. On WhatsApp the first reply leads with 112 (a chat cannot show it before the first message).
Architecture rules
* Read architecture.md before changing the pipeline. If code and that file disagree, ask.
* Start the workflow when the reporter submits, not on the S3 upload event.
* The LLM only extracts and explains. Eligibility, urgency and matching are deterministic code and Cedar policies.
* Validate Bedrock output against the JSON schema. Invalid output goes to a coordinator.
* Claim beds and bundles with DynamoDB conditional writes. Never read, check, then write.
* Four tables: Tickets, Supply, Volunteers, Events. Every status change appends to Events.
Gotchas
* Dedupe: geohash precision 7 is about 150 m. Query the 8 neighbouring cells too.
* Dedupe: GSI reads are eventually consistent, so simultaneous reports can create duplicates. Guard ticket creation with a conditional write on a lock item.
* waitForTaskToken needs a Standard Step Functions workflow, not Express. Set a timeout for escalation.
* Accept/Decline links open a confirm page that sends a POST. A GET must not change state, because link previews can trigger it.
* S3 lifecycle expiry works in days, not hours, and deletion is not instant.
* SNS SMS to India has sender registration rules, and sandbox accounts can text only verified numbers. Keep a mock notifier for development.
* Amazon Connect cannot order Indian phone numbers. Use WhatsApp for voice intake.
* DynamoDB conditions cannot compare two comparisons (`(a = :x) = (:k = :x)` is a ValidationException). Branch in code; cover every new condition in the DynamoDB Local test.
* Escalating a safeguarding ticket is always P0, decided inside `escalate()`, never by the caller.
* Seed supply is written only on stack create. A changed seed on a live stack needs `npx tsx services/src/local/reseedSupply.ts <SupplyTable>` (same item ids overwrite; it resets [FAKE] stock).
* `cdk deploy` alone leaves Amplify's placeholder page. Build web/ against the outputs and upload it (the web step of scripts/cloudshell-deploy.sh).
* Never paste a Meta access token or Groq API key into chat, code or CDK context. Each goes only into its Secrets Manager secret, typed by a person. Send the Groq key only to api.groq.com.
* Cloud API webhook: check X-Hub-Signature-256 on the raw body before parsing. Send the token only to Meta hosts.
* WhatsApp free-form replies work only within 24 hours of the user's last message. A later update (Assigned, Resolved) needs a Meta-approved template.
* Citizen-page text goes through `useT()` (web/src/lib/i18n.tsx). A server status message needs a Hindi entry with the exact English key; a test checks every one.
* Nova and other services may differ by region. Keep region and model ID in config.
* Cedar: compute time values (such as hoursSinceConfirmed) in code and pass them as context.
* API views must strip rawImageKey, taskToken and handoff hashes. The coordinator view once leaked rawImageKey.
* A Lambda that calls a shared use case (rankForTicket, holds, timers) needs that use case's IAM and env too. In-memory tests never catch it: pin each grant in infra/test/stack.test.ts.
* Night runs show only to verified volunteers; a live test that dispatches at night must verify its volunteers.
* MapLibre: add sources and layers only after that map instance's style has loaded (a new instance resets it); a map error must never take down the page.
* Vitest pulls its own Vite version: keep web/vite.config.ts out of web's tsc include.
* Events sort key is the ticket version (vNNNNNNNNNN), not the timestamp: same-millisecond changes listed out of order. The in-memory repo hides this, so test against DynamoDB Local.
* Filter a queue (P0, a shelter) in the query, before any cap. Filtering a capped list let newer P2 tickets hide a P0.
* CDK: a workflow-step Lambda that sets timers must not reference the timer Lambda, which references the state machine (a cycle). Build the ARN from a fixed function name.
* DynamoDB: always loop LastEvaluatedKey (Limit applies before FilterExpression, so one page is never the whole answer). Never fetch a whole table for a map, match or inbox: query a geo index by zone or viewport.
PWA
* Camera: <input type="file" accept="image/*" capture="environment">, not getUserMedia.
* Citizens never log in or install. Volunteers and coordinators use Cognito.
* Offline reports queue in IndexedDB and retry on the online event and on app focus. Do not depend on Background Sync (unreliable on iOS).
* Never cache authenticated API responses in the service worker.
Coding style
Follow the Ponytail rules in AGENTS.md (smallest complete change, reuse before writing, never cut validation, error handling, security or accessibility). Where they and this file differ, this file wins.
@AGENTS.md
When you get something wrong
Add one short rule under Gotchas so it does not happen again. Delete rules that no longer prevent mistakes.
