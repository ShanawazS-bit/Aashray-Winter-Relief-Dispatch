<p align="center">
  <img src="web/public/assets/ashray-logo.png" alt="Aashray logo" width="120">
</p>

<h1 align="center">Aashray · Winter Relief Dispatch</h1>

<p align="center">
  <b>See someone sleeping out in the cold? One photo and a pin turns it into a verified volunteer run:<br>a shelter bed, a blanket bundle or a hot meal, on its way tonight.</b>
</p>

<p align="center">
  <a href="https://main.d1ex86gt1idvjx.amplifyapp.com"><b>Live app</b></a> ·
  <a href="#run-it-in-2-minutes">Run locally</a> ·
  <a href="#2-built-on-aws">Built on AWS</a> ·
  <a href="#the-hard-parts">The hard parts</a>
</p>

<p align="center">
  <img alt="Built on AWS" src="https://img.shields.io/badge/built%20on-AWS-FF9900?logo=amazonwebservices&logoColor=white">
  <img alt="Installable PWA" src="https://img.shields.io/badge/PWA-installable-5A0FC8">
  <img alt="Tests" src="https://img.shields.io/badge/tests-418%20passed-2ea44f">
  <img alt="Live tests" src="https://img.shields.io/badge/live%20AWS%20tests-22%2F22-2ea44f">
  <img alt="Coverage" src="https://img.shields.io/badge/coverage-90%25-2ea44f">
</p>

> Built for WeMakeDevs **Winter Hacks**. All shelters, volunteers and supplies in this repo are **[FAKE]** seed data, set in Jharkhand (Ranchi, Jamshedpur, Dhanbad).

---

## 1. Idea and impact

**Every winter, people die of cold on Indian streets, sometimes a few hundred metres from an empty shelter bed.** The help exists: night shelters, NGO blanket drives, caterers throwing away wedding food. What's missing is the link between the person who *sees* someone in the cold and the people who *can* help.

Today that link is a WhatsApp forward that nobody owns. Aashray makes it one loop, owned at every step:

```
report  →  triage  →  dedupe  →  match  →  dispatch  →  verify
```

| Who | What they do | Why they'd use it this season |
|---|---|---|
| **Citizen** passing by | Takes one photo, answers a few taps, sends. No login, no install. Also works on **WhatsApp**. | Doing something takes 20 seconds instead of feeling helpless. |
| **Volunteer** (approved) | Gets nearby requests, accepts as a pair at night, delivers, proves it. | Their evening goes where it's needed, not to a spot already covered. |
| **Shelter caretaker** | Updates tonight's free beds and meals, confirms arrivals with a one-time code. | Beds fill with the people who need them, with no phone calls. |
| **Food donor** (caterer, mess) | Lists surplus food, or sends a Hindi or English **voice note** on WhatsApp. | Leftover food feeds people instead of going in the bin. |
| **Coordinator** (NGO) | Watches a live map and heatmap, handles urgent cases, approves people. | One screen shows the whole night. |

**Safety comes before speed.** Faces are blurred before anything reads a photo. Reports involving children go to a coordinator with official helplines, never to volunteers. "Declined help" is a valid outcome: no one is forced into help. The report screen shows a **112 emergency button** before anything else.

## 2. Built on AWS

Every hosted part runs on AWS, defined in one **AWS CDK** stack (`infra/`) and deployed in `ap-south-1`.

```mermaid
flowchart LR
  C[Citizen PWA<br/>Amplify Hosting] -->|report| W[AWS WAF] --> A[API Gateway]
  WA[WhatsApp] -->|webhook| A
  STAFF[Volunteer · Caretaker · Coordinator] --> CG[Cognito] --> A
  A --> L[Lambda]
  L --> S3[(S3 + KMS)]
  L --> D[(DynamoDB)]
  L --> SF{{Step Functions}}
  SF --> R[Rekognition<br/>face blur]
  SF --> VP[Verified Permissions<br/>Cedar rules]
  SF --> LOC[Amazon Location<br/>road-time ranking]
  SF --> EB[EventBridge Scheduler<br/>waves and timers]
  SF --> SNS[SNS alerts]
  L --> B[Bedrock Nova<br/>voice-note extraction]
```

| Job | AWS service |
|---|---|
| Web app hosting, installable PWA | **Amplify Hosting** |
| Infrastructure as code | **AWS CDK**, one stack; every Lambda has its own least-privilege IAM role, pinned in tests |
| API and compute | **API Gateway** + **Lambda** (TypeScript, Powertools for AWS Lambda) |
| Abuse protection on the public report API | **AWS WAF** |
| The dispatch workflow | **Step Functions** (Standard, `waitForTaskToken` for accept) |
| Timers: second dispatch wave, no-movement check, booking expiry | **EventBridge Scheduler** |
| Who may get which bed or bundle | **Amazon Verified Permissions** (Cedar policies) |
| Nearest help by road time, map tiles | **Amazon Location Service**, rendered with MapLibre GL |
| Face blur | **Amazon Rekognition** |
| Reading donor voice notes | **Amazon Bedrock** (Nova 2 Lite), output validated against a schema |
| Photos | **S3** with presigned uploads, **KMS** encryption, a 1-day lifecycle backstop |
| Data | **DynamoDB**: Tickets, Supply, Volunteers, Events (every status change is recorded) |
| Staff sign-in | **Cognito** (volunteer, caretaker, coordinator, donor groups) |
| Urgent alerts | **SNS** |
| Config and secrets | **SSM Parameter Store**, **Secrets Manager** |
| Monitoring | **CloudWatch**, **X-Ray** |

The language model only extracts and explains. Who is eligible, how urgent a case is and who gets matched are decided by deterministic code and Cedar policies.

## 3. Design and usability

- **Citizens never sign up.** Open the link, tap **Report**, take a photo, allow location, answer a few big buttons (how many people, no cover, wet clothes, elderly, not responding), send.
- **Three words of status.** Reporters see only **Received → Assigned → Resolved**: no map, no pin, no volunteer's name. The API enforces this, not just the UI.
- **English and हिन्दी** on every citizen screen.
- **Works with bad signal.** A report made offline waits on the phone and sends when the network returns.
- **Installable.** Add it to the home screen on Android or iOS and it opens like an app.
- **WhatsApp front door** for people who won't open a link: send a photo and a location pin. Type `STATUS` to check, `CHILD` if a child may be involved.
- **One clear screen per role:** volunteers get an inbox and an Accept button, caretakers get tonight's stock and a code, coordinators get a live map with teams on the way, a heatmap of reports and an urgent queue.

## 4. The execution

**It works end to end, on real AWS.** The one feature we're proudest of is the whole loop:

> **A report from a phone becomes a verified rescue, and nobody sees anything they shouldn't.**
>
> A citizen sends a photo and a pin → faces are blurred → duplicate reports of the same spot merge → the closest free bed is held atomically → the 5 nearest volunteers are pinged, then 10 more after 90 s → at night the run starts only when **two** volunteers accept → the coordinator watches them move on the map → at the shelter the caretaker reads out a one-time code, and the volunteer enters it with a drop-off photo → the reporter's screen turns **Resolved** → the raw photo is deleted.

| Check | Result |
|---|---|
| Unit and integration tests (Vitest, with DynamoDB Local) | **418 passed** |
| Live tests against the deployed AWS stack | **22 / 22 passed** |
| Code coverage | **90% lines, 88% branches** |
| Real phone over WhatsApp: photo, pin, ticket, blur | **Passed** |
| Typecheck, lint, `cdk synth` | **Clean** |

Every dispatch rule is enforced on the server and has its own test: no solo runs at night, volunteers see nothing until approved, a shelter handoff needs both photo and code, stale reports are not dispatched, food past its pickup window is not sent, and supply holds are released when a team drops out.

## The hard parts

**1. "Don't send one person alone at 2 AM."**
A night run needs two volunteers who both accept, and the workflow must move on exactly once.
- **Fix:** the Step Functions run waits on a task token, and each accept is a DynamoDB conditional write.
- **Result:** the second accept completes the team. A first accept with no partner times out to a coordinator. Buddy pairs can accept together in one transaction.

**2. Five people report the same man on the same bench.**
Without dedupe, five volunteers turn up at once.
- **Fix:** reports are grouped by geohash (about 150 m) plus the 8 neighbouring cells.
- **The catch:** DynamoDB indexes are eventually consistent, so two reports in the same second can both create tickets.
- **Fix for that:** a lock item claimed with a conditional write, so exactly one ticket wins.

**3. Two teams grabbing the last bed.**
"Read, check, then write" double-books.
- **Fix:** every bed and blanket hold is a single conditional write.
- **Big shelters:** their stock is split into shards, so a busy night doesn't fight over one row.
- **Expiry:** holds expire on a timer if the team drops out.

**4. Privacy for photos of vulnerable people.**
- **Blur first:** the blur Lambda is the only thing allowed to read raw photos (IAM, tested). If blurring fails, the ticket goes to a human and the photo is never shown.
- **On close:** the location is coarsened, and photos, codes and tokens are deleted.
- **Logs:** they go through an allowlist, so coordinates and phone numbers never reach CloudWatch.

**5. Proving the person actually reached the shelter.**
A photo alone can be faked.
- **Fix:** the caretaker's screen shows a server-generated one-time code; the volunteer enters it along with the drop-off photo.
- **The code:** stored hashed, single use, expiring, with limited attempts.

**6. India-specific platform limits.**
- **Phone numbers:** Amazon Connect can't order Indian numbers, so **WhatsApp** became the chat and voice front door.
- **SMS:** SMS to India needs sender (DLT) registration, so alerts go by email, with a mock notifier in development.
- **Transcribe:** our AWS organization's policy blocks Amazon Transcribe. Donor voice notes go to Groq's hosted open Whisper, the audio is deleted at once, and Bedrock does the extraction. It's the one documented exception; we switch back the day the policy lifts.

**7. Bugs that only the real database shows.**
Our in-memory tests passed, but real DynamoDB rejected a condition that compared two comparisons, which blocked every approval. Events written in the same millisecond also listed out of order.
- **Fix:** the suite runs against **DynamoDB Local**, plus a live suite against the deployed stack.
- **Since then:** every bug becomes a rule and a test.

**8. A webhook that couldn't be verified.**
Meta's WhatsApp verification ran before our secrets were filled in, so the webhook returned errors.
- **Fix:** the endpoint answers Meta's verification handshake first. It still checks the signature on every message before reading it.

## Run it in 2 minutes

No AWS account needed: the API runs in memory with a mock blur and a mock notifier.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173 and try the loop:

1. **Report:** tap Report, add a photo, tap **Use Demo GPS (Ranchi)**, answer the taps, send. The status shows **Received**.
2. **Coordinator:** open `/staff`, pick **[FAKE] Coordinator** and open the ticket: blurred photo, urgency, held bed, audit trail.
3. **Volunteer:** pick **[FAKE] Asha** and accept. At night the run waits for **[FAKE] Ravi** to accept too.
4. **Handoff:** pick the shelter's **[FAKE] Caretaker** and generate a code. Back as the volunteer, add the drop-off photo and enter the code.
5. The reporter's status turns **Resolved**.

To try the night rules during the day, shift the dev clock: `curl -X POST localhost:8787/dev/clock -d '{"offsetMs": -36000000}'`.

## Checks

```bash
npm run typecheck && npm test && npm run lint && npm run build
```

```bash
cd infra && npx cdk synth --quiet
```

The DynamoDB tests run when DynamoDB Local is up: `npm run ddb:local`, then `npm run test:integration`.

## Deploy to your own AWS account

This creates billable resources. From **AWS CloudShell** in `ap-south-1`:

```bash
cd /tmp && git clone https://github.com/ShanawazS-bit/RaahatSetu.git && cd RaahatSetu && bash scripts/cloudshell-deploy.sh
```

The script runs the checks, deploys the CDK stack, builds the PWA against the new API, uploads it to Amplify and prints the URL. Remove everything with `cd infra && npx cdk destroy`.

<details>
<summary><b>WhatsApp setup</b> (Meta Cloud API test number)</summary>

1. Deploy with `-c whatsappMetaPhoneNumberId=<Phone Number ID from Meta's API Setup page>`.
2. In Secrets Manager, open the secret named in the `WhatsAppSecretName` output and fill in `accessToken` and `appSecret`. Never paste them anywhere else.
3. In the Meta app, under WhatsApp > Configuration, set the callback URL to the `WhatsAppWebhookUrl` output and the verify token to the secret's `verifyToken`, then subscribe to `messages`.
4. Add up to 5 tester phones; Meta's test number can only message those.

Or use **AWS End User Messaging Social**: link a WhatsApp Business Account, then deploy with `-c whatsappWabaId=... -c whatsappPhoneNumberId=...`.
</details>

## Repo layout

| Path | What |
|---|---|
| `web/` | React + Vite + TypeScript PWA: citizen, volunteer, caretaker, coordinator and donor screens |
| `services/src/lib/` | Pure rules: night rule, freshness, triage, matching, handoff codes, geohash |
| `services/src/core/` | Use cases and the router, depending only on ports |
| `services/src/adapters/` | AWS adapters, plus in-memory ones for tests and local dev |
| `services/policies/` | Cedar policies for supply allocation |
| `infra/` | The CDK stack and its tests |
| `services/src/seed.ts` | [FAKE] shelters, blanket depots and meal points |

## Not built yet

- Live WebSocket updates.
- Pushed WhatsApp status messages: these need Meta-approved templates, so citizens type `STATUS` for now.
- Food packs delivered straight to people outside: packs go to meal points for now.

## Screenshots

| Home | Report in a few taps | Volunteer alert |
|:---:|:---:|:---:|
| <img src="Screenshots/1-home.png" width="240" alt="Home screen"> | <img src="Screenshots/2-report.png" width="240" alt="Report form"> | <img src="Screenshots/3-volunteer-alert.png" width="240" alt="Volunteer alert"> |

| Coordinator heatmap | Ticket and audit trail | Reporter status |
|:---:|:---:|:---:|
| <img src="Screenshots/4-coordinator-heatmap.png" width="240" alt="Coordinator heatmap"> | <img src="Screenshots/5-ticket-and-audit-trail.png" width="240" alt="Ticket and audit trail"> | <img src="Screenshots/6-reporter-status.png" width="240" alt="Reporter status"> |

Real app screens with demo data. Shelters and volunteers marked [FAKE] are not real.
