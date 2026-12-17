import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { DispatchStack } from '../lib/dispatch-stack.js';

let t: Template;
beforeAll(() => {
  // Skip esbuild bundling: these tests check resources, not code.
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new DispatchStack(app, 'Test', {
    env: { region: 'ap-southeast-2', account: '111111111111' },
    bedrockModelId: 'global.amazon.nova-2-lite-v1:0',
    bedrockFoundationModel: 'amazon.nova-2-lite-v1:0',
    webOrigins: ['http://localhost:5173'],
    handoffCodeDigits: 6,
    acceptWaitMinutes: 15,
    createGuardrail: true,
    whatsapp: { mode: 'social', wabaId: 'waba-0123456789abcdef0123456789abcdef', phoneNumberId: 'phone-number-id-0123456789abcdef0123456789abcdef' },
  });
  t = Template.fromStack(stack);
}, 60_000);

describe('infrastructure rules', () => {
  it('uses a Standard workflow (waitForTaskToken is not supported on Express)', () => {
    t.hasResourceProperties('AWS::StepFunctions::StateMachine', { StateMachineType: 'STANDARD' });
  });

  it('has exactly four tables', () => {
    t.resourceCountIs('AWS::DynamoDB::Table', 4);
  });

  it('has geo indexes so maps, matching and inboxes never scan a table', () => {
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'byOpenZone',
          KeySchema: [
            { AttributeName: 'openZone', KeyType: 'HASH' },
            { AttributeName: 'geohash7', KeyType: 'RANGE' },
          ],
        }),
      ]),
    });
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: 'byZone',
          KeySchema: [
            { AttributeName: 'zone', KeyType: 'HASH' },
            { AttributeName: 'itemId', KeyType: 'RANGE' },
          ],
        }),
      ],
    });
  });

  it('encrypts images with KMS, blocks public access and expires image prefixes after 1 day', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: { ServerSideEncryptionConfiguration: [Match.objectLike({ ServerSideEncryptionByDefault: { SSEAlgorithm: 'aws:kms', KMSMasterKeyID: Match.anyValue() } })] },
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ Prefix: 'raw/', ExpirationInDays: 1, Status: 'Enabled' })]),
      },
    });
  });

  it('WhatsApp: own encrypted topic, its own role, never reads raw photos', () => {
    t.hasResourceProperties('AWS::SNS::Topic', { DisplayName: 'WRD inbound WhatsApp', KmsMasterKeyId: Match.anyValue() });
    t.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'lambda' });
    t.hasResourceProperties('AWS::DynamoDB::Table', { GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'byPhone' })]) });
    const wa = JSON.stringify(Object.entries(t.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('WhatsApp'))![1]);
    expect(wa).toContain('social-messaging:SendWhatsAppMessage');
    expect(wa).not.toContain('transcribe:'); // the org SCP blocks Transcribe; voice goes to Groq
    expect(wa).toMatch(/GroqApiKeySecret/); // reads only its own Groq key secret
    const others = Object.entries(t.findResources('AWS::IAM::Policy')).filter(([id]) => !id.startsWith('WhatsApp'));
    expect(others.filter(([, p]) => JSON.stringify(p).includes('GroqApiKeySecret'))).toEqual([]);
    for (const prefix of ['voice/', 'transcripts/']) {
      t.hasResourceProperties('AWS::S3::Bucket', { LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Prefix: prefix, ExpirationInDays: 1 })]) } });
    }
  });

  it('everything that books food can rank, hold and time it (found live: AccessDenied on Food ready)', () => {
    const policies = Object.entries(t.findResources('AWS::IAM::Policy'));
    for (const name of ['DonorApi', 'WhatsApp', 'MatchStep']) {
      const doc = JSON.stringify(policies.find(([id]) => id.startsWith(`${name}ServiceRoleDefaultPolicy`))![1]);
      expect(doc, name).toContain('verifiedpermissions:IsAuthorized');
      expect(doc, name).toContain('geo-routes:CalculateRouteMatrix');
      expect(doc, name).toMatch(/SupplyTable|Supply[0-9A-F]{8}/);
    }
    for (const name of ['DonorApi', 'WhatsApp']) {
      const doc = JSON.stringify(policies.find(([id]) => id.startsWith(`${name}ServiceRoleDefaultPolicy`))![1]);
      expect(doc, name).toContain('scheduler:CreateSchedule');
      const fn = Object.entries(t.findResources('AWS::Lambda::Function')).find(([id]) => id.startsWith(name) && !id.includes('Webhook'))![1];
      expect(Object.keys(fn.Properties.Environment.Variables), name).toEqual(expect.arrayContaining(['POLICY_STORE_ID', 'TIMER_GROUP']));
    }
  });

  it('the reporter cancel route is public, and the public Lambda never touches volunteers', () => {
    const paths = Object.values(t.findResources('AWS::ApiGateway::Resource')).map((r) => r.Properties.PathPart);
    expect(paths).toContain('cancel');
    const pub = JSON.stringify(Object.entries(t.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('PublicApiServiceRoleDefaultPolicy'))![1]);
    expect(pub).not.toMatch(/Volunteers/); // a cancel is refused once any volunteer is involved
    expect(pub).not.toMatch(/"s3:GetObject"/);
  });

  it('protects the API with WAF', () => {
    t.resourceCountIs('AWS::WAFv2::WebACLAssociation', 1);
    t.hasResourceProperties('AWS::WAFv2::WebACL', { Scope: 'REGIONAL' });
    // Both public write paths are rate limited per IP: citizen reports and the WhatsApp webhook.
    const rules = Object.values(t.findResources('AWS::WAFv2::WebACL'))[0]!.Properties.Rules as { Name: string; Statement: { RateBasedStatement?: { ScopeDownStatement: { ByteMatchStatement: { SearchString: string } } } } }[];
    const limited = rules.map((r) => r.Statement.RateBasedStatement?.ScopeDownStatement.ByteMatchStatement.SearchString).filter(Boolean);
    expect(limited.sort()).toEqual(['/v1/reports', '/v1/whatsapp/webhook']);
  });

  it('gives every application Lambda its own role', () => {
    const fns = Object.values(t.findResources('AWS::Lambda::Function')).filter((f) => f.Properties.Handler !== 'index.handler' || f.Properties.Runtime?.startsWith('nodejs22'));
    const roles = fns.map((f) => JSON.stringify(f.Properties.Role));
    expect(new Set(roles).size).toBe(roles.length);
  });

  it('only the blur function can read raw images', () => {
    const readers = Object.entries(t.findResources('AWS::IAM::Policy'))
      .filter(([, p]) =>
        (p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]).some(
          (s) => [s.Action].flat().some((a) => a === 's3:GetObject' || a === 's3:*') && JSON.stringify(s.Resource).includes('raw/'),
        ),
      )
      .map(([id]) => id);
    expect(readers).toHaveLength(1);
    expect(readers[0]).toMatch(/^BlurStep/);
  });

  it('never logs workflow execution data (task tokens)', () => {
    t.hasResourceProperties('AWS::StepFunctions::StateMachine', { LoggingConfiguration: Match.objectLike({ IncludeExecutionData: false }) });
  });

  it('keeps model ID in SSM config', () => {
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/wrd/bedrock/model-id', Value: 'global.amazon.nova-2-lite-v1:0' });

    // Only WhatsApp voice-note extraction calls the model, and only through the configured inference profile.
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).toContain('inference-profile/global.amazon.nova-2-lite-v1:0');
    expect(policies).toContain('arn:aws:bedrock:::foundation-model/amazon.nova-2-lite-v1:0');
    expect(policies.match(/bedrock:InferenceProfileArn/g)?.length).toBe(2); // 2 conditions x 1 function (WhatsApp)
    const triage = JSON.stringify(Object.entries(t.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('TriageStep'))![1]);
    expect(triage).not.toMatch(/bedrock:|s3:GetObject/); // triage is rules over taps (kms only for the encrypted tables)

    // Self sign-ups join the volunteer group through a post-confirmation trigger, which may only add to groups.
    t.hasResourceProperties('AWS::Cognito::UserPool', { LambdaConfig: { PostConfirmation: Match.anyValue() } });
    expect(policies).toContain('cognito-idp:AdminAddUserToGroup');
    expect(policies).not.toMatch(/cognito-idp:\*/);

    // Cedar policies load into a STRICT policy store, one resource per services/policies/*.cedar file.
    t.hasResourceProperties('AWS::VerifiedPermissions::PolicyStore', { ValidationSettings: { Mode: 'STRICT' } });
    t.resourceCountIs('AWS::VerifiedPermissions::Policy', 6);

    // Donors: their own group, a sparse byDonor index, and a role that can upload a tray photo
    // but never read any image. Supply only through holds (a booking holds meal point space).
    t.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: 'donor' });
    t.hasResourceProperties('AWS::DynamoDB::Table', { GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'byDonor' })]) });
    const donorPolicy = JSON.stringify(Object.entries(t.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('DonorApi'))![1]);
    expect(donorPolicy).toContain('s3:PutObject');
    expect(donorPolicy).not.toContain('s3:GetObject');
    expect(policies).toContain('verifiedpermissions:IsAuthorized');
    expect(policies).toContain('geo-routes:CalculateRouteMatrix');
    expect(policies).toContain('::provider/default');
    // Only the functions that rank supply (match, and food bookings) may ask Cedar or Amazon Location.
    const roleNames = Object.entries(t.findResources('AWS::IAM::Policy'))
      .filter(([, r]) => JSON.stringify(r).includes('verifiedpermissions:IsAuthorized') || JSON.stringify(r).includes('geo-routes:'))
      .map(([id]) => id.replace(/ServiceRole.*/, ''));
    expect(roleNames.sort()).toEqual(['DonorApi', 'MatchStep', 'WhatsApp']);

    // Timers: a Scheduler group, a role only Scheduler can assume, used only to invoke the timer Lambda.
    t.hasResourceProperties('AWS::Scheduler::ScheduleGroup', { Name: 'wrd-timers' });
    t.hasResourceProperties('AWS::DynamoDB::Table', { GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'byArea' })]) });
    const timerSetters = Object.entries(t.findResources('AWS::IAM::Policy'))
      .filter(([, r]) => JSON.stringify(r).includes('scheduler:CreateSchedule'))
      .map(([id]) => id.replace(/ServiceRole.*$/, ''))
      .sort();
    expect(timerSetters).toEqual(['AwaitAcceptStep', 'DonorApi', 'VolunteerApi', 'WhatsApp']); // donor, WhatsApp: a food booking's expiry timer

    // Alerts: two encrypted topics, no SMS, publish only by functions that escalate.
    expect(Object.keys(t.findResources('AWS::SNS::Topic')).filter((k) => /^P[02]Alerts/.test(k))).toHaveLength(2);
    expect(JSON.stringify(t.findResources('AWS::SNS::Subscription'))).not.toContain('"sms"');
    const publishers = Object.entries(t.findResources('AWS::IAM::Policy'))
      .filter(([, r]) => JSON.stringify(r).includes('sns:Publish') && JSON.stringify(r).includes('P0Alerts'))
      .map(([id]) => id.replace(/ServiceRole.*$/, ''))
      .sort();
    expect(publishers).toEqual(['BlurStep', 'EscalateStep', 'HoldSweeper', 'MatchStep', 'PublicApi', 'TriageStep', 'VolunteerApi', 'WhatsApp']); // WhatsApp submits reports, which can reopen a stale ticket
    for (const [, r] of Object.entries(t.findResources('AWS::IAM::Policy'))) {
      const doc = JSON.stringify(r);
      if (doc.includes('iam:PassRole')) expect(doc).toContain('scheduler.amazonaws.com');
    }
  });
});

describe('WhatsApp through the Meta Cloud API', () => {
  let c: Template;
  beforeAll(() => {
    const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
    const stack = new DispatchStack(app, 'TestCloud', {
      env: { region: 'ap-southeast-2', account: '111111111111' },
      bedrockModelId: 'global.amazon.nova-2-lite-v1:0',
      bedrockFoundationModel: 'amazon.nova-2-lite-v1:0',
      webOrigins: ['http://localhost:5173'],
      handoffCodeDigits: 6,
      acceptWaitMinutes: 15,
      createGuardrail: false,
      whatsapp: { mode: 'cloud-api', metaPhoneNumberId: '1620771004442749' },
    });
    c = Template.fromStack(stack);
  }, 60_000);

  it('keeps the token in Secrets Manager, exposes an unauthenticated webhook, and drops the End User Messaging wiring', () => {
    c.hasResourceProperties('AWS::SecretsManager::Secret', { GenerateSecretString: Match.objectLike({ GenerateStringKey: 'verifyToken' }) });
    const methods = Object.values(c.findResources('AWS::ApiGateway::Method')).filter((m) => JSON.stringify(m).includes('WhatsAppWebhook'));
    expect(methods.map((m) => m.Properties.HttpMethod).sort()).toEqual(['GET', 'POST']);
    expect(methods.every((m) => m.Properties.AuthorizationType === 'NONE')).toBe(true);
    expect(Object.keys(c.findResources('Custom::AWS')).some((id) => id.startsWith('WhatsAppEventDestination'))).toBe(false);
    const hook = JSON.stringify(Object.entries(c.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('WhatsAppWebhook'))![1]);
    expect(hook).toContain('sns:Publish');
    expect(hook).toContain('secretsmanager:GetSecretValue');
    expect(hook).not.toMatch(/dynamodb|s3:|social-messaging/);
    const wa = JSON.stringify(Object.entries(c.findResources('AWS::IAM::Policy')).find(([id]) => /^WhatsAppServiceRole/.test(id))![1]);
    expect(wa).not.toContain('social-messaging');
    expect(JSON.stringify(c.toJSON())).not.toContain('EAA'); // no Meta token ever lands in the template
  });
});
