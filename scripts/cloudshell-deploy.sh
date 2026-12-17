#!/usr/bin/env bash
# Deploys the Winter Relief Dispatch stack and web app from AWS CloudShell (already signed in).
# Creates billable AWS resources. Run it yourself, from the repo root, in ap-southeast-2:
#   bash scripts/cloudshell-deploy.sh
# Re-running it is safe: CDK updates the stack and the web app is redeployed.
set -euo pipefail

REGION=ap-southeast-2
MODEL_PROFILE=global.amazon.nova-2-lite-v1:0
export AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION
cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$*"; }

step "Account and Region"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
echo "Account $ACCOUNT, Region $REGION"
node -e 'const [maj] = process.versions.node.split(".").map(Number); if (maj < 20) { console.error(`Node ${process.versions.node} is too old: need 20+`); process.exit(1); }'
echo "Node $(node -v)"

step "Bedrock model profile $MODEL_PROFILE"
STATUS=$(aws bedrock list-inference-profiles --region "$REGION" \
  --query "inferenceProfileSummaries[?inferenceProfileId=='$MODEL_PROFILE'].status | [0]" --output text 2>/dev/null || echo "None")
if [ "$STATUS" != "ACTIVE" ]; then
  echo "The inference profile $MODEL_PROFILE is not ACTIVE in $REGION (got: $STATUS)."
  echo "Pick an ACTIVE one from: aws bedrock list-inference-profiles --region $REGION"
  echo "and set bedrockModelId / bedrockFoundationModel in infra/cdk.json."
  exit 1
fi
echo "ACTIVE"

step "Install dependencies"
npm ci --no-audit --no-fund

step "Checks (typecheck, unit and integration tests, synth)"
npm run typecheck
npm test
(cd infra && npx cdk synth --quiet)

step "CDK bootstrap (once per account and Region)"
(cd infra && npx cdk bootstrap "aws://$ACCOUNT/$REGION")

step "Deploy the stack (CDK asks you to confirm any IAM changes)"
(cd infra && npx cdk deploy --outputs-file ../cdk-outputs.json)

out() { node -e "const o=require('./cdk-outputs.json'); console.log(Object.values(o)[0]['$1'])"; }
API_URL=$(out ApiUrl)
POOL=$(out UserPoolId)
CLIENT=$(out UserPoolClientId)
APP_ID=$(out AmplifyAppId)
WEB_URL=$(out WebUrl)
MAP_KEY=$(aws location describe-key --key-name "$(out MapKeyName)" --query Key --output text)

step "Build the web app against the deployed API"
cat > web/.env.production.local <<EOF
VITE_API_URL=${API_URL%/}
VITE_AUTH_MODE=cognito
VITE_USER_POOL_ID=$POOL
VITE_USER_POOL_CLIENT_ID=$CLIENT
VITE_LOCATION_API_KEY=$MAP_KEY
VITE_LOCATION_REGION=$REGION
EOF
npm run build -w @wrd/web
rm -f web-dist.zip && (cd web/dist && zip -qr ../../web-dist.zip .)

step "Upload to Amplify Hosting"
read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name main --query '[jobId, zipUploadUrl]' --output text)
curl -fsS -X PUT -H 'Content-Type: application/zip' --upload-file web-dist.zip "$UPLOAD_URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name main --job-id "$JOB_ID" --query 'jobSummary.status' --output text
for _ in $(seq 1 60); do
  S=$(aws amplify get-job --app-id "$APP_ID" --branch-name main --job-id "$JOB_ID" --query 'job.summary.status' --output text)
  [ "$S" = "SUCCEED" ] && break
  [ "$S" = "FAILED" ] && { echo "Amplify deployment failed"; exit 1; }
  sleep 5
done

step "Done"
echo "Web app:  $WEB_URL"
echo "API:      $API_URL"
echo "Next: create staff users (see README, 'Test Tier 1 on AWS')."
