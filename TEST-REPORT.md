# Test report: first AWS deployment (2026-12-17)

Stack `WinterReliefDispatch`, Sydney (ap-southeast-2), with WhatsApp in Meta Cloud API mode (Meta test number). All shelters, volunteers and supply are **[FAKE]** seed data, now in Jharkhand (Ranchi, Jamshedpur, Dhanbad).

- Web app: https://main.dppsyjf4soul3.amplifyapp.com
- API: https://5qh1cmf8xa.execute-api.ap-southeast-2.amazonaws.com/v1/

## Result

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

## Not tested, or not passing

- **Bedrock triage:** not run live. The test photos have no person in them, so Rekognition sends them to a coordinator before Bedrock is called.
- **Service worker:** wouldn't register in the embedded test browser. The server sends `sw.js` correctly; check it once in Chrome. Offline reports use IndexedDB, not the service worker.
- **WhatsApp messages:** none sent or received yet. That needs the access token and app secret in Secrets Manager and the webhook set in Meta.
- **Staff screens:** the volunteer, coordinator and caretaker screens were covered through the API, not clicked through in a browser.
- **Night rule:** runs in ST-05 only when the test happens between 10 PM and 6 AM IST. Unit tests cover it either way.
