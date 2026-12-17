# Winter Relief Dispatch

Report → triage → dedupe → match → dispatch → verify, for people sleeping out in a cold wave. Hackathon build. **All shelters, volunteers and supplies are fake seed data.** See `Source-of-Truth.md` (spec) and `architecture.md` (what's built and why).

Taken from Aashray v3: the reporter answers a few taps (people count, no cover, wet clothes, elderly, not responding) and fixed rules set urgency, with no AI reading the report photo. The citizen pages have an English/हिन्दी switch. Donors see proof of delivery: the time the meal point confirmed it with its one-time code, and nothing about where.

## Run it locally (no AWS needed)

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173. The API runs in memory on port 8787 with tap-based triage (no model), a dev "detector" that pixelates the centre 90% of each photo, and a mock notifier. Restarting the server wipes all data.

### Demo script (3 minutes)

1. **Report** (phone or browser): the 112 button comes first. Take a photo, allow location, then send. The status shows **Received**.
2. **Coordinator**: go to `/staff`, pick **[FAKE] Coordinator**, then open the ticket. It shows the blurred photo, extracted headcount and urgency, the held shelter bed and the audit trail.
3. **Night dispatch** (10 PM to 6 AM IST, or any run that would end after 10 PM): pick **[FAKE] Asha** and accept. The ticket waits for a second volunteer and the reporter still sees **Received**. Then pick **[FAKE] Ravi** and accept. The ticket is assigned and the reporter sees **Assigned**. In daytime, one accept assigns it. **[FAKE] NGO Partner Van** can go alone at night.
4. **Handoff**: pick the caretaker of the shelter named on the run (for example **[FAKE] Caretaker, Jama Masjid**) and generate a code. Switch back to the volunteer: take the drop-off photo, enter the code, then tap **Helped**. The reporter sees **Resolved**.
5. **Stock**: on `/caretaker`, under **Tonight's Stock**, the caretaker sets free beds and meal point portions and marks the place open or closed. Coordinators correct any item (blanket depots) on the **Shelters** tab.

To demo daytime rules at night (or the reverse), shift the dev server clock: `curl -X POST localhost:8787/dev/clock -d '{"offsetMs": -36000000}'`.

## Checks

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run lint
```

```bash
npm run build
```

```bash
cd infra && npx cdk synth --quiet
```

`npm test` includes the integration tests in `services/test/integration/`: the real dev HTTP server, the deployed Step Functions definition run against the real step handlers, and DynamoDB. The DynamoDB tests skip unless DynamoDB Local (AWS's local engine, about 43 MB, Java 17+) is running. To run them:

```bash
mkdir -p .dynamodb-local && curl -fsSL https://d1ni2b6xgvw0s0.cloudfront.net/v2.x/dynamodb_local_latest.tar.gz | tar -xz -C .dynamodb-local
```

```bash
npm run ddb:local
```

```bash
npm run test:integration
```

## Deploy to AWS from CloudShell (creates billable resources)

Region: `ap-southeast-2` (Sydney), the AWS project's Region. No keys are needed: CloudShell is already signed in.

1. In the AWS console, switch to **Asia Pacific (Sydney)** and open **CloudShell**.
2. Clone into `/tmp`, because CloudShell's home folder holds only 1 GB and the dependencies need about 750 MB:

```bash
cd /tmp && git clone -b feat/tier1-dispatch-loop https://github.com/ShanawazS-bit/RaahatSetu.git && cd RaahatSetu
```

3. Deploy. The script checks the account, the Region and the Bedrock profile, runs the checks, bootstraps CDK, deploys (CDK asks you to confirm IAM changes), builds the web app against the new API and uploads it to Amplify Hosting:

```bash
bash scripts/cloudshell-deploy.sh
```

It prints the web URL at the end. Re-running it updates everything. `/tmp` is cleared when CloudShell restarts, so clone again next time.

SMS is mocked (notifications are only logged). Real SNS SMS to India needs DLT sender registration: do not enable it without that.

Config lives in `infra/cdk.json`: region, Bedrock model ID, handoff code digits (6), accept wait (15 min), guardrail on or off.

## Test Tier 1 on AWS

Staff accounts are created by an admin. Run these in CloudShell with your own email addresses (Cognito emails each a temporary password):

```bash
POOL=$(node -e "console.log(Object.values(require('./cdk-outputs.json'))[0].UserPoolId)")
```

```bash
aws cognito-idp admin-create-user --user-pool-id "$POOL" --username COORDINATOR_EMAIL --user-attributes Name=email,Value=COORDINATOR_EMAIL Name=email_verified,Value=true Name=given_name,Value=Coordinator
```

```bash
aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username COORDINATOR_EMAIL --group-name coordinator
```

For a caretaker, do the same with `--group-name caretaker`, and also set their shelter:

```bash
aws cognito-idp admin-update-user-attributes --user-pool-id "$POOL" --username CARETAKER_EMAIL --user-attributes Name=custom:shelterId,Value=shelter-fake-01
```

Then, on the web URL:

1. **Volunteer:** sign up on the Staff page (any email you can read). The sign-up trigger puts you in the volunteer group, but you see no tickets yet.
2. **Coordinator:** sign in and approve the volunteer.
3. **Citizen:** open the report page on a phone (no login), check the 112 button shows first, take a photo and submit. Stand near the fake seed shelters in Ranchi, Jamshedpur or Dhanbad, or the match finds no supply and the ticket goes to the coordinator queue.
4. **Volunteer:** the request appears in the inbox (allow rough location). Accept, then confirm on the confirm page.
5. **Caretaker:** sign in and read the handoff code for the incoming person. The volunteer enters it, adds the drop-off photo and closes the run.
6. **Citizen:** the status page shows only Received, Assigned, Resolved.

Between 10 PM and 6 AM IST a run needs two volunteers to accept.

To remove everything:

```bash
cd infra && npx cdk destroy
```

## Built in Tier 2

Cedar supply rules in Verified Permissions, Amazon Location road-time ranking, wave dispatch (closest 5, then the next 10 after 90 s), buddy teams, separate P0/P2 coordinator alerts (SNS email), bed slot sharding for large shelters, and the 20-minute no-movement timer. See `architecture.md`.

Optional: `npx cdk deploy -c alertEmail=you@example.org` subscribes an address to both alert topics (confirm by email).

## Food rescue

Caterers sign up as food donors (a coordinator approves them) and list surplus food: packaging, portions, pickup point and a photo of the packed trays. A caterer can also book ahead ("ready later", for example when a wedding ends) and tap Food ready with the tray photo when it's packed; nothing is dispatched before that. The volunteer judges the food at pickup, and food not matched to a volunteer within 3 hours of being ready (a placeholder) is not sent. The cutoff applies at matching; a volunteer who has already accepted is not stopped by it. Individual packs can go with any volunteer. Bulk vessels go only with a volunteer whose coordinator-checked vehicle is a car or van, and only to a shelter kitchen or hunger spot that can serve them. 

## WhatsApp

Citizens can report on WhatsApp: send a photo and a location pin (type CHILD if a child may be involved, STATUS to check). Mess managers who linked their number on the donor page can list food with a voice note in Hindi or English, then the tray photo. Both use the same pipeline as the app. Photos pass through Meta before we blur them.

Two ways to switch it on. Locally and in tests a mock messenger stands in.

- **AWS End User Messaging Social:** link a WhatsApp Business Account in its console, then deploy with `-c whatsappWabaId=waba-... -c whatsappPhoneNumberId=phone-number-id-...`.
- **Meta Cloud API (works with Meta's test number):**
  1. Deploy with `-c whatsappMetaPhoneNumberId=<Phone Number ID from Meta's API Setup page>`.
  2. In Secrets Manager, open the secret named in the `WhatsAppSecretName` output and fill in `accessToken` (a permanent system-user token with `whatsapp_business_messaging`) and `appSecret` (Meta app, App settings > Basic). Never paste them anywhere else.
  3. In the Meta app, WhatsApp > Configuration: callback URL = the `WhatsAppWebhookUrl` output, verify token = the secret's `verifyToken`. Subscribe to the `messages` field.
  4. Add up to 5 tester phones on the API Setup page; the test number can only message those.

## Not built yet

WebSocket live updates, CloudWatch RUM. Food packs delivered to individual people (packs go to meal points only). Pushed WhatsApp status updates (need Meta-approved templates; citizens type STATUS instead).
