import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as amplify from 'aws-cdk-lib/aws-amplify';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as ddb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as location from 'aws-cdk-lib/aws-location';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as snsSubs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as avp from 'aws-cdk-lib/aws-verifiedpermissions';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import * as cr from 'aws-cdk-lib/custom-resources';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { Construct } from 'constructs';
import { seedSupplyRows } from '../../services/src/seed.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const HANDLERS = path.join(ROOT, 'services', 'src', 'handlers');
const POLICIES = path.join(ROOT, 'services', 'policies');

export interface DispatchStackProps extends StackProps {
  /** Cross-region inference profile or model ID. Region-dependent: keep in config. */
  bedrockModelId: string;
  /** Foundation model behind the profile, for IAM. */
  bedrockFoundationModel: string;
  /** Extra allowed web origins (for example http://localhost:5173 for local dev against AWS). */
  webOrigins: string[];
  handoffCodeDigits: number;
  acceptWaitMinutes: number;
  createGuardrail: boolean;
  /** Optional coordinator email for P0 and P2 alerts (SNS email; never SMS). Confirm the subscription by email. */
  alertEmail?: string;
  /**
   * WhatsApp front door. Absent: nothing is created.
   * - social: AWS End User Messaging Social. Link the WABA in the console first, then pass its ids.
   * - cloud-api: Meta's Cloud API directly (works with Meta's test number). CDK makes the secret and
   *   the webhook; a person fills in the access token and app secret.
   */
  whatsapp?: { mode: 'social'; wabaId: string; phoneNumberId: string } | { mode: 'cloud-api'; metaPhoneNumberId: string; graphVersion?: string };
}

export class DispatchStack extends Stack {
  constructor(scope: Construct, id: string, props: DispatchStackProps) {
    super(scope, id, props);

    // ---------- Frontend hosting (Amplify; deploy the built web/dist as a manual deployment) ----------
    const web = new amplify.CfnApp(this, 'Web', {
      name: 'winter-relief-dispatch',
      platform: 'WEB',
      customRules: [
        { source: '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff2?|ttf|map|json|webmanifest)$)([^.]+$)/>', target: '/index.html', status: '200' },
      ],
    });
    const branch = new amplify.CfnBranch(this, 'WebMain', { appId: web.attrAppId, branchName: 'main', stage: 'PRODUCTION' });
    const amplifyOrigin = `https://${branch.branchName}.${web.attrDefaultDomain}`;
    const origins = [amplifyOrigin, ...props.webOrigins];

    // ---------- Keys, secrets, config ----------
    const key = new kms.Key(this, 'DataKey', { enableKeyRotation: true, description: 'Winter Relief Dispatch images and data' });
    const pepper = new secrets.Secret(this, 'Pepper', {
      description: 'HMAC pepper for handoff codes and actor pseudonyms',
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    const modelParam = new ssm.StringParameter(this, 'BedrockModelParam', {
      parameterName: '/wrd/bedrock/model-id',
      stringValue: props.bedrockModelId,
      description: 'Bedrock model or inference profile ID. Availability differs by region.',
    });
    const digitsParam = new ssm.StringParameter(this, 'HandoffDigitsParam', {
      parameterName: '/wrd/handoff/code-digits',
      stringValue: String(props.handoffCodeDigits),
    });

    // ---------- Data: four tables ----------
    const tableDefaults = {
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      encryption: ddb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.DESTROY, // hackathon: fake data only
    };
    const tickets = new ddb.Table(this, 'Tickets', {
      ...tableDefaults,
      partitionKey: { name: 'pk', type: ddb.AttributeType.STRING },
      stream: ddb.StreamViewType.NEW_AND_OLD_IMAGES, // for live coordinator updates (Tier 2)
      timeToLiveAttribute: 'ttl',
    });
    // Sparse: only open tickets carry openZone (geohash-4), so closed tickets never cost a read.
    // Dedupe (exact geohash7), the volunteer inbox (3x3 zones) and the live map (viewport cells)
    // all read this index instead of scanning.
    tickets.addGlobalSecondaryIndex({
      indexName: 'byOpenZone',
      partitionKey: { name: 'openZone', type: ddb.AttributeType.STRING },
      sortKey: { name: 'geohash7', type: ddb.AttributeType.STRING },
    });
    tickets.addGlobalSecondaryIndex({
      indexName: 'byStatus',
      partitionKey: { name: 'status', type: ddb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: ddb.AttributeType.NUMBER },
    });
    // Sparse: only food runs carry donorId, so a donor reads only their own listings.
    tickets.addGlobalSecondaryIndex({
      indexName: 'byDonor',
      partitionKey: { name: 'donorId', type: ddb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: ddb.AttributeType.NUMBER },
    });
    const supply = new ddb.Table(this, 'Supply', { ...tableDefaults, partitionKey: { name: 'pk', type: ddb.AttributeType.STRING } });
    // Matching and the supply map read by zone. Hold items have no zone, so they stay out of it.
    supply.addGlobalSecondaryIndex({
      indexName: 'byZone',
      partitionKey: { name: 'zone', type: ddb.AttributeType.STRING },
      sortKey: { name: 'itemId', type: ddb.AttributeType.STRING },
    });
    // TTL clears expired buddy pairing invites (the code also checks expiry: TTL can lag).
    const volunteers = new ddb.Table(this, 'Volunteers', { ...tableDefaults, partitionKey: { name: 'volunteerId', type: ddb.AttributeType.STRING }, timeToLiveAttribute: 'ttl' });
    // Wave dispatch: free volunteers by rough area (geohash-4 of the ~5 km cell their app sends).
    volunteers.addGlobalSecondaryIndex({
      indexName: 'byArea',
      partitionKey: { name: 'areaZone', type: ddb.AttributeType.STRING },
      sortKey: { name: 'volunteerId', type: ddb.AttributeType.STRING },
    });
    // Sparse: only donors who linked a WhatsApp number carry phoneHash (a keyed hash, never the number).
    volunteers.addGlobalSecondaryIndex({ indexName: 'byPhone', partitionKey: { name: 'phoneHash', type: ddb.AttributeType.STRING } });
    const events = new ddb.Table(this, 'Events', {
      ...tableDefaults,
      partitionKey: { name: 'ticketId', type: ddb.AttributeType.STRING },
      sortKey: { name: 'sk', type: ddb.AttributeType.STRING },
    });

    // ALL FAKE SEED DATA, labelled [FAKE]. Written once on stack create.
    // Sharded shelters add one row per shard. BatchWriteItem takes at most 25 rows a call.
    const seedRows = seedSupplyRows(Date.now());
    for (let i = 0; i < seedRows.length; i += 25) {
      new cr.AwsCustomResource(this, `SeedSupplyBatch${i / 25}`, {
        onCreate: {
          service: 'DynamoDB',
          action: 'batchWriteItem',
          parameters: { RequestItems: { [supply.tableName]: seedRows.slice(i, i + 25).map((row) => ({ PutRequest: { Item: marshall(row) } })) } },
          physicalResourceId: cr.PhysicalResourceId.of(`seed-supply-${i / 25}`),
        },
        policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: [supply.tableArn] }),
        installLatestAwsSdk: false,
      });
    }

    // ---------- Images ----------
    const bucket = new s3.Bucket(this, 'Images', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      // Backstop only: code deletes raw images right after blur and everything on close. Expiry works in days and is not instant.
      lifecycleRules: ['raw/', 'blurred/', 'dropoff/', 'voice/', 'transcripts/'].map((prefix) => ({ prefix, expiration: Duration.days(1) })),
      cors: [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: origins, allowedHeaders: ['*'], maxAge: 3000 }],
    });

    // ---------- Auth: citizens never log in; volunteers, coordinators and caretakers use Cognito ----------
    const userPool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: true, // volunteers sign up, then need coordinator approval before seeing any ticket
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { givenName: { required: true, mutable: true } },
      // signupRole: what a self sign-up asked to be (volunteer or donor). Either way a coordinator
      // must approve before they see or list anything.
      customAttributes: { shelterId: new cognito.StringAttribute({ mutable: true }), signupRole: new cognito.StringAttribute({ mutable: false, maxLen: 16 }) },
      passwordPolicy: { minLength: 10 },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const userPoolClient = userPool.addClient('WebClient', {
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      // shelterId is set by admins only; users may not write it.
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ givenName: true, email: true }).withCustomAttributes('signupRole'),
    });
    for (const g of ['volunteer', 'coordinator', 'caretaker', 'donor']) {
      new cognito.CfnUserPoolGroup(this, `Group-${g}`, { userPoolId: userPool.userPoolId, groupName: g });
    }

    // ---------- Bedrock Guardrail ----------
    let guardrailEnv: Record<string, string> = {};
    let guardrailArn: string | undefined;
    if (props.createGuardrail) {
      const guardrail = new bedrock.CfnGuardrail(this, 'TriageGuardrail', {
        name: 'wrd-triage',
        blockedInputMessaging: 'BLOCKED',
        blockedOutputsMessaging: 'BLOCKED',
        contentPolicyConfig: {
          filtersConfig: [
            { type: 'SEXUAL', inputStrength: 'HIGH', outputStrength: 'HIGH', inputModalities: ['TEXT', 'IMAGE'], outputModalities: ['TEXT'] },
            { type: 'VIOLENCE', inputStrength: 'NONE', outputStrength: 'HIGH' },
            { type: 'HATE', inputStrength: 'HIGH', outputStrength: 'HIGH' },
            { type: 'INSULTS', inputStrength: 'NONE', outputStrength: 'HIGH' },
            { type: 'MISCONDUCT', inputStrength: 'NONE', outputStrength: 'HIGH' },
            { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
          ],
        },
        sensitiveInformationPolicyConfig: {
          piiEntitiesConfig: [
            { type: 'PHONE', action: 'ANONYMIZE' },
            { type: 'EMAIL', action: 'ANONYMIZE' },
          ],
        },
      });
      const version = new bedrock.CfnGuardrailVersion(this, 'TriageGuardrailVersion', { guardrailIdentifier: guardrail.attrGuardrailId });
      guardrailEnv = { GUARDRAIL_ID: guardrail.attrGuardrailId, GUARDRAIL_VERSION: version.attrVersion };
      guardrailArn = guardrail.attrGuardrailArn;
    }

    // ---------- Lambdas: one role each, least privilege ----------
    const common = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(15),
      tracing: lambda.Tracing.ACTIVE,
      projectRoot: ROOT,
      depsLockFilePath: path.join(ROOT, 'package-lock.json'),
      bundling: { format: OutputFormat.CJS, minify: true, sourceMap: true, target: 'node22' },
      environment: {
        NODE_OPTIONS: '--enable-source-maps',
        POWERTOOLS_SERVICE_NAME: 'winter-relief-dispatch',
        POWERTOOLS_LOG_LEVEL: 'INFO',
        TICKETS_TABLE: tickets.tableName,
        SUPPLY_TABLE: supply.tableName,
        VOLUNTEERS_TABLE: volunteers.tableName,
        EVENTS_TABLE: events.tableName,
        BUCKET: bucket.bucketName,
        HANDOFF_CODE_DIGITS: digitsParam.stringValue,
        ACCEPT_WAIT_MS: String(props.acceptWaitMinutes * 60_000),
      },
    };
    const fn = (id: string, file: string, handler: string, extra: Partial<lambda.FunctionProps> = {}) =>
      new NodejsFunction(this, id, {
        ...common,
        entry: path.join(HANDLERS, file),
        handler,
        logGroup: new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
        ...extra,
        environment: { ...common.environment, ...(extra.environment ?? {}) },
      });

    const prefix = (p: string) => bucket.arnForObjects(`${p}*`);
    const s3Policy = (actions: string[], prefixes: string[]) =>
      new iam.PolicyStatement({ actions, resources: prefixes.map(prefix) });

    // Workflow steps
    const blurFn = fn('BlurStep', 'steps.ts', 'blur', { memorySize: 1536, timeout: Duration.seconds(60) });
    // Triage is rules over the reporter's taps: no model, no image access.
    const triageFn = fn('TriageStep', 'steps.ts', 'triage', { timeout: Duration.seconds(30) });
    // ---------- Cedar (Verified Permissions): which supply a ticket may be allocated ----------
    // The same files the local Cedar engine runs in dev and tests. STRICT: a policy that does not
    // match the schema fails the deploy instead of failing at 2 AM.
    const policyStore = new avp.CfnPolicyStore(this, 'SupplyPolicies', {
      description: 'Winter Relief Dispatch: supply allocation rules (fake seed data only)',
      validationSettings: { mode: 'STRICT' },
      schema: { cedarJson: JSON.stringify(JSON.parse(readFileSync(path.join(POLICIES, 'schema.cedarschema.json'), 'utf8'))) },
    });
    for (const file of readdirSync(POLICIES).filter((f) => f.endsWith('.cedar')).sort()) {
      const id = file.replace(/\.cedar$/, '');
      new avp.CfnPolicy(this, `Policy-${id}`, {
        policyStoreId: policyStore.attrPolicyStoreId,
        definition: { static: { description: id, statement: readFileSync(path.join(POLICIES, file), 'utf8') } },
      });
    }

    const matchFn = fn('MatchStep', 'steps.ts', 'match');
    /** Ranking supply (core/rank.ts): Cedar decides, Amazon Location orders. Match, and food bookings that hold ahead. */
    const canRank = (f: NodejsFunction) => {
      f.addEnvironment('POLICY_STORE_ID', policyStore.attrPolicyStoreId);
      // BatchIsAuthorized has no IAM action of its own: it is authorized as IsAuthorized.
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['verifiedpermissions:IsAuthorized'], resources: [policyStore.attrArn] }));
      f.addToRolePolicy(
        new iam.PolicyStatement({ actions: ['geo-routes:CalculateRouteMatrix'], resources: [`arn:aws:geo-routes:${this.region}::provider/default`] }),
      );
    };
    canRank(matchFn);
    const awaitFn = fn('AwaitAcceptStep', 'steps.ts', 'awaitAccept');
    const escalateFn = fn('EscalateStep', 'steps.ts', 'escalate');

    // Self sign-ups join the volunteer group (still unapproved). The pool ARN is built from the
    // account and Region because referencing the pool here would make a dependency cycle.
    const postConfirmFn = fn('PostConfirmation', 'postConfirmation.ts', 'handler', { environment: {} });
    postConfirmFn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['cognito-idp:AdminAddUserToGroup'], resources: [`arn:aws:cognito-idp:${this.region}:${this.account}:userpool/*`] }),
    );
    userPool.addTrigger(cognito.UserPoolOperation.POST_CONFIRMATION, postConfirmFn);
    const sweepFn = fn('HoldSweeper', 'steps.ts', 'sweep', { timeout: Duration.seconds(60) });

    // API
    const publicFn = fn('PublicApi', 'publicApi.ts', 'handler', { environment: { ALLOWED_ORIGIN: origins.join(',') } });
    const volunteerFn = fn('VolunteerApi', 'volunteerApi.ts', 'handler', { environment: { ALLOWED_ORIGIN: origins.join(','), PEPPER_SECRET_ARN: pepper.secretArn } });
    const caretakerFn = fn('CaretakerApi', 'caretakerApi.ts', 'handler', { environment: { ALLOWED_ORIGIN: origins.join(','), PEPPER_SECRET_ARN: pepper.secretArn } });
    const donorFn = fn('DonorApi', 'donorApi.ts', 'handler', { environment: { ALLOWED_ORIGIN: origins.join(','), PEPPER_SECRET_ARN: pepper.secretArn } });
    const coordinatorFn = fn('CoordinatorApi', 'coordinatorApi.ts', 'handler', { environment: { ALLOWED_ORIGIN: origins.join(','), PEPPER_SECRET_ARN: pepper.secretArn } });

    // Anything that can escalate or close touches tickets, events, volunteers (release) and supply (release hold).
    for (const f of [blurFn, triageFn, matchFn, escalateFn, sweepFn, volunteerFn, coordinatorFn]) {
      tickets.grantReadWriteData(f);
      events.grantWriteData(f);
      volunteers.grantReadWriteData(f);
      supply.grantReadWriteData(f);
    }
    tickets.grantReadWriteData(awaitFn);
    volunteers.grantReadData(awaitFn); // includes the byArea index
    tickets.grantReadWriteData(publicFn);
    events.grantWriteData(publicFn);
    tickets.grantReadWriteData(caretakerFn);
    supply.grantReadWriteData(caretakerFn); // its own place's stock counts (checked in code)
    events.grantReadData(coordinatorFn);
    for (const f of [volunteerFn, caretakerFn, coordinatorFn, donorFn]) pepper.grantRead(f);
    // Donors: create their food runs, read their own listings (byDonor), register themselves.
    tickets.grantReadWriteData(donorFn);
    supply.grantReadWriteData(donorFn); // a booking holds meal point space; Food ready and expiry release it
    canRank(donorFn);
    events.grantWriteData(donorFn);
    volunteers.grantReadWriteData(donorFn);

    // Images: each function gets only the prefixes it needs. Nobody but blur ever reads raw/.
    publicFn.addToRolePolicy(s3Policy(['s3:PutObject', 's3:DeleteObject'], ['raw/'])); // presign upload, delete a duplicate's photo unread
    publicFn.addToRolePolicy(s3Policy(['s3:DeleteObject'], ['blurred/'])); // a cancelled report's photo
    supply.grantReadWriteData(publicFn); // a cancelled report releases its supply hold (never before a volunteer accepts)
    donorFn.addToRolePolicy(s3Policy(['s3:PutObject'], ['raw/'])); // presign the tray photo upload only: never reads it
    blurFn.addToRolePolicy(s3Policy(['s3:GetObject', 's3:DeleteObject'], ['raw/']));
    blurFn.addToRolePolicy(s3Policy(['s3:PutObject'], ['blurred/']));
    volunteerFn.addToRolePolicy(s3Policy(['s3:PutObject', 's3:GetObject', 's3:DeleteObject'], ['dropoff/']));
    volunteerFn.addToRolePolicy(s3Policy(['s3:GetObject'], ['blurred/']));
    volunteerFn.addToRolePolicy(s3Policy(['s3:DeleteObject'], ['blurred/', 'raw/']));
    coordinatorFn.addToRolePolicy(s3Policy(['s3:GetObject'], ['blurred/']));
    coordinatorFn.addToRolePolicy(s3Policy(['s3:DeleteObject'], ['blurred/', 'raw/', 'dropoff/']));
    for (const f of [publicFn, blurFn, volunteerFn]) key.grantEncryptDecrypt(f);
    key.grantEncrypt(donorFn);
    key.grantDecrypt(coordinatorFn);

    blurFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['rekognition:DetectFaces', 'rekognition:DetectLabels'], resources: ['*'] }));
    // Bedrock through one inference profile only. The three statements follow the AWS docs for
    // cross-Region (and global) inference: the profile, then the model only when reached through it.
    const profileArn = `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${props.bedrockModelId}`;
    const viaProfile = { StringEquals: { 'bedrock:InferenceProfileArn': profileArn } };
    const grantBedrock = (f: lambda.Function) => {
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: [profileArn] }));
      f.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:InvokeModel'],
          resources: [`arn:aws:bedrock:*::foundation-model/${props.bedrockFoundationModel}`],
          conditions: viaProfile,
        }),
      );
      if (props.bedrockModelId.startsWith('global.')) {
        // Global profiles also check a Region-less model ARN (aws:RequestedRegion is "unspecified").
        f.addToRolePolicy(
          new iam.PolicyStatement({
            actions: ['bedrock:InvokeModel'],
            resources: [`arn:aws:bedrock:::foundation-model/${props.bedrockFoundationModel}`],
            conditions: viaProfile,
          }),
        );
      }
      if (guardrailArn) f.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock:ApplyGuardrail'], resources: [guardrailArn] }));
    };

    // ---------- Workflow (Standard: waitForTaskToken is not supported on Express) ----------
    const payload = (extra: Record<string, unknown> = {}) => sfn.TaskInput.fromObject({ ticketId: sfn.JsonPath.stringAt('$.ticketId'), ...extra });
    const done = new sfn.Succeed(this, 'Done');
    const escalate = new tasks.LambdaInvoke(this, 'Escalate', {
      lambdaFunction: escalateFn,
      payload: payload({ error: sfn.JsonPath.objectAt('$.error') }),
      resultPath: sfn.JsonPath.DISCARD,
    })
      .addRetry({ maxAttempts: 3, interval: Duration.seconds(2) })
      .next(new sfn.Succeed(this, 'Escalated'));

    const step = (id: string, f: lambda.IFunction) => {
      const t = new tasks.LambdaInvoke(this, id, {
        lambdaFunction: f,
        payload: payload(),
        resultSelector: { 'next.$': '$.Payload.next' },
        resultPath: `$.${id.toLowerCase()}`,
      });
      t.addCatch(escalate, { resultPath: '$.error' });
      return t;
    };
    const stopIf = (id: string, key: string) => new sfn.Choice(this, `${id}?`).when(sfn.Condition.stringEquals(`$.${key}.next`, 'stop'), done);

    const blur = step('Blur', blurFn);
    const triage = step('Triage', triageFn);
    const match = step('Match', matchFn);
    const awaitAccept = new tasks.LambdaInvoke(this, 'AwaitAccept', {
      lambdaFunction: awaitFn,
      integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: payload({ taskToken: sfn.JsonPath.taskToken }),
      // Escalation timer: no team in time goes to a coordinator. The night rule is never relaxed.
      taskTimeout: sfn.Timeout.duration(Duration.minutes(props.acceptWaitMinutes)),
      resultPath: sfn.JsonPath.DISCARD,
    });
    awaitAccept.addCatch(escalate, { resultPath: '$.error' });

    const dispatch = match.next(stopIf('Matched', 'match').otherwise(awaitAccept.next(done)));
    const definition = new sfn.Choice(this, 'Resume?')
      .when(sfn.Condition.booleanEquals('$.resume', true), dispatch)
      .otherwise(blur.next(stopIf('Blurred', 'blur').otherwise(triage.next(stopIf('Triaged', 'triage').otherwise(dispatch)))));

    const machine = new sfn.StateMachine(this, 'Dispatch', {
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(definition),
      timeout: Duration.hours(2),
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, 'DispatchLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
        level: sfn.LogLevel.ERROR,
        includeExecutionData: false, // never log task tokens or payloads
      },
    });
    for (const f of [publicFn, coordinatorFn, donorFn]) {
      f.addEnvironment('STATE_MACHINE_ARN', machine.stateMachineArn);
      machine.grantStartExecution(f);
    }
    volunteerFn.addEnvironment('STATE_MACHINE_ARN', machine.stateMachineArn);
    machine.grantTaskResponse(volunteerFn);

    // ---------- Coordinator alerts: P0 (safeguarding, act now) and P2 (routine) on separate topics ----------
    // Own key, so publishers get no access to the image key. Messages carry no location or personal data.
    const alertKey = new kms.Key(this, 'AlertKey', { enableKeyRotation: true, description: 'Coordinator alert topics', removalPolicy: RemovalPolicy.DESTROY });
    const p0 = new sns.Topic(this, 'P0Alerts', { displayName: 'WRD P0 safeguarding', masterKey: alertKey });
    const p2 = new sns.Topic(this, 'P2Alerts', { displayName: 'WRD P2 coordinator queue', masterKey: alertKey });
    if (props.alertEmail) for (const t of [p0, p2]) t.addSubscription(new snsSubs.EmailSubscription(props.alertEmail));
    // Every function that can escalate a ticket.
    for (const f of [blurFn, triageFn, matchFn, escalateFn, sweepFn, volunteerFn, publicFn]) {
      f.addEnvironment('P0_TOPIC_ARN', p0.topicArn);
      f.addEnvironment('P2_TOPIC_ARN', p2.topicArn);
      p0.grantPublish(f);
      p2.grantPublish(f);
    }

    // ---------- WhatsApp front door: citizens report, donors list food by voice note ----------
    // Inbound messages: End User Messaging Social -> SNS (own key) -> one Lambda. Replies go back the same way.
    let whatsappFn: NodejsFunction | undefined;
    let waWebhookFn: NodejsFunction | undefined;
    if (props.whatsapp) {
      const wa = props.whatsapp;
      const fromService = (service: string) =>
        new iam.ServicePrincipal(service, { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } });
      const waKey = new kms.Key(this, 'WhatsAppKey', { enableKeyRotation: true, description: 'Inbound WhatsApp events', removalPolicy: RemovalPolicy.DESTROY });
      const inbound = new sns.Topic(this, 'WhatsAppInbound', { displayName: 'WRD inbound WhatsApp', masterKey: waKey });
      // Cloud API mode: token and app secret are filled in by a person; the verify token is generated here.
      const waSecret =
        wa.mode === 'cloud-api'
          ? new secrets.Secret(this, 'WhatsAppCloudApiSecret', {
              description: 'Meta WhatsApp Cloud API: fill in accessToken (system user) and appSecret',
              generateSecretString: { secretStringTemplate: JSON.stringify({ accessToken: '', appSecret: '' }), generateStringKey: 'verifyToken', excludePunctuation: true, passwordLength: 40 },
            })
          : undefined;
      // Groq (hosted open Whisper) for donor voice notes: the org SCP blocks Amazon Transcribe here.
      // The apiKey is filled in by a person; until then voice notes get the "list on the website" reply.
      const groqSecret = new secrets.Secret(this, 'GroqApiKeySecret', {
        description: 'Groq API key for donor voice-note transcription: fill in apiKey',
        generateSecretString: { secretStringTemplate: JSON.stringify({ apiKey: '' }), generateStringKey: 'unused', excludePunctuation: true },
      });
      new CfnOutput(this, 'GroqSecretName', { value: groqSecret.secretName });
      if (wa.mode === 'social') {
        waKey.grant(fromService('social-messaging.amazonaws.com'), 'kms:GenerateDataKey*', 'kms:Decrypt');
        inbound.addToResourcePolicy(new iam.PolicyStatement({ actions: ['sns:Publish'], principals: [fromService('social-messaging.amazonaws.com')], resources: [inbound.topicArn] }));
      }

      whatsappFn = fn('WhatsApp', 'whatsapp.ts', 'handler', {
        timeout: Duration.seconds(90), // includes a voice note's transcription (Groq, up to 30 s)
        environment: {
          PEPPER_SECRET_ARN: pepper.secretArn,
          BEDROCK_MODEL_ID: modelParam.stringValue,
          ...guardrailEnv,
          KMS_KEY_ARN: key.keyArn,
          ...(wa.mode === 'social'
            ? { WA_PHONE_NUMBER_ID: wa.phoneNumberId }
            : { WA_SECRET_ARN: waSecret!.secretArn, META_PHONE_NUMBER_ID: wa.metaPhoneNumberId, META_GRAPH_VERSION: wa.graphVersion ?? 'v26.0' }),
          STATE_MACHINE_ARN: machine.stateMachineArn,
          P0_TOPIC_ARN: p0.topicArn,
          P2_TOPIC_ARN: p2.topicArn,
          WEB_URL: amplifyOrigin, // donor sign-up link in replies
          GROQ_SECRET_ARN: groqSecret.secretArn,
        },
      });
      groqSecret.grantRead(whatsappFn);
      inbound.addSubscription(new snsSubs.LambdaSubscription(whatsappFn));
      tickets.grantReadWriteData(whatsappFn); // reports, food runs, chat sessions (CHAT#)
      events.grantWriteData(whatsappFn);
      volunteers.grantReadData(whatsappFn); // byPhone lookup and approval check only
      supply.grantReadWriteData(whatsappFn); // a voice booking holds meal point space; the tray photo releases it
      canRank(whatsappFn);
      pepper.grantRead(whatsappFn);
      machine.grantStartExecution(whatsappFn);
      p0.grantPublish(whatsappFn);
      p2.grantPublish(whatsappFn);
      grantBedrock(whatsappFn);
      key.grantEncryptDecrypt(whatsappFn);
      // Media lands in raw/ (photos, read only by blur) and voice/ (read here to send to Groq). It never reads raw/.
      whatsappFn.addToRolePolicy(s3Policy(['s3:PutObject', 's3:DeleteObject'], ['raw/', 'voice/']));
      whatsappFn.addToRolePolicy(s3Policy(['s3:GetObject'], ['voice/']));
      if (wa.mode === 'social') {
        const phoneArn = `arn:aws:social-messaging:${this.region}:${this.account}:phone-number-id/${wa.phoneNumberId.replace(/^phone-number-id-/, '')}`;
        whatsappFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['social-messaging:SendWhatsAppMessage', 'social-messaging:GetWhatsAppMessageMedia'], resources: [phoneArn] }));

        // Point the linked WABA's events at the topic (one destination per WABA). Removed on delete.
        const wabaArn = `arn:aws:social-messaging:${this.region}:${this.account}:waba/${wa.wabaId.replace(/^waba-/, '')}`;
        const destination = (arns: string[]) => ({
          service: 'SocialMessaging',
          action: 'putWhatsAppBusinessAccountEventDestinations',
          parameters: { id: wa.wabaId, eventDestinations: arns.map((eventDestinationArn) => ({ eventDestinationArn })) },
          physicalResourceId: cr.PhysicalResourceId.of(`${wa.wabaId}-events`),
        });
        new cr.AwsCustomResource(this, 'WhatsAppEventDestination', {
          onCreate: destination([inbound.topicArn]),
          onUpdate: destination([inbound.topicArn]),
          onDelete: destination([]),
          policy: cr.AwsCustomResourcePolicy.fromStatements([
            new iam.PolicyStatement({ actions: ['social-messaging:PutWhatsAppBusinessAccountEventDestinations'], resources: [wabaArn] }),
          ]),
        });
      } else {
        // Meta calls the webhook; it checks the signature and only publishes to the inbound topic.
        waSecret!.grantRead(whatsappFn);
        waWebhookFn = fn('WhatsAppWebhook', 'whatsappWebhook.ts', 'handler', {
          environment: { WA_SECRET_ARN: waSecret!.secretArn, INBOUND_TOPIC_ARN: inbound.topicArn, META_PHONE_NUMBER_ID: wa.metaPhoneNumberId },
        });
        waSecret!.grantRead(waWebhookFn);
        inbound.grantPublish(waWebhookFn);
      }
    }

    // ---------- One-off timers (EventBridge Scheduler): dispatch wave 2, 20-minute no-movement ----------
    const timerGroup = new scheduler.ScheduleGroup(this, 'Timers', { scheduleGroupName: 'wrd-timers' });
    // A fixed name lets the timer setters build its ARN without referencing the function, which
    // would close a loop (await step -> timer Lambda -> state machine -> await step).
    const timerFnName = `${this.stackName}-timers`.slice(0, 64);
    const timerFnArn = `arn:aws:lambda:${this.region}:${this.account}:function:${timerFnName}`;
    const timerFn = fn('TimerHandler', 'timers.ts', 'handler', { functionName: timerFnName, environment: { STATE_MACHINE_ARN: machine.stateMachineArn } });
    for (const t of [tickets, volunteers, supply]) t.grantReadWriteData(timerFn);
    events.grantWriteData(timerFn);
    machine.grantStartExecution(timerFn); // a no-movement re-queue resumes the workflow at Match
    timerFn.addToRolePolicy(s3Policy(['s3:DeleteObject'], ['raw/'])); // an expired food booking's tray photo, unread
    const schedulerRole = new iam.Role(this, 'TimerInvokeRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
      description: 'Lets EventBridge Scheduler invoke the timer Lambda, and nothing else',
    });
    schedulerRole.addToPolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [timerFnArn] }));
    // Only these functions set or clear timers. The timer Lambda itself never does.
    for (const f of [awaitFn, volunteerFn, donorFn, ...(whatsappFn ? [whatsappFn] : [])]) { // donor, WhatsApp: a food booking's expiry timer
      f.addEnvironment('TIMER_GROUP', timerGroup.scheduleGroupName);
      f.addEnvironment('TIMER_TARGET_ARN', timerFnArn);
      f.addEnvironment('TIMER_ROLE_ARN', schedulerRole.roleArn);
      f.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
          resources: [`arn:aws:scheduler:${this.region}:${this.account}:schedule/${timerGroup.scheduleGroupName}/*`],
        }),
      );
      f.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['iam:PassRole'],
          resources: [schedulerRole.roleArn],
          conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
        }),
      );
    }

    // Supply holds expire and release (EventBridge Scheduler).
    new scheduler.Schedule(this, 'HoldSweep', {
      schedule: scheduler.ScheduleExpression.rate(Duration.minutes(5)),
      target: new schedulerTargets.LambdaInvoke(sweepFn, {}),
      description: 'Release expired supply holds and escalate their tickets',
    });

    // ---------- API ----------
    const api = new apigw.RestApi(this, 'Api', {
      restApiName: 'winter-relief-dispatch',
      deployOptions: {
        stageName: 'v1',
        tracingEnabled: true,
        throttlingRateLimit: 50,
        throttlingBurstLimit: 100,
        metricsEnabled: true,
        loggingLevel: apigw.MethodLoggingLevel.OFF, // request logs could carry coordinates
      },
      defaultCorsPreflightOptions: {
        allowOrigins: origins,
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        allowHeaders: ['content-type', 'authorization', 'x-status-token'],
      },
    });
    for (const type of [apigw.ResponseType.DEFAULT_4XX, apigw.ResponseType.DEFAULT_5XX]) {
      api.addGatewayResponse(`Cors${type.responseType}`, {
        type,
        // Errors carry no data; auth is a bearer header, not cookies, so '*' is safe here.
        responseHeaders: { 'Access-Control-Allow-Origin': "'*'" },
      });
    }
    const authorizer = new apigw.CognitoUserPoolsAuthorizer(this, 'Authorizer', { cognitoUserPools: [userPool] });
    const authed = { authorizer, authorizationType: apigw.AuthorizationType.COGNITO };

    const pub = new apigw.LambdaIntegration(publicFn);
    api.root.addResource('config').addMethod('GET', pub);
    const reports = api.root.addResource('reports');
    reports.addMethod('POST', pub);
    reports.addResource('upload').addMethod('POST', pub);
    const oneReport = reports.addResource('{id}');
    oneReport.addResource('status').addMethod('GET', pub);
    oneReport.addResource('cancel').addMethod('POST', pub); // the reporter's status token; before any volunteer accepts
    for (const [name, f] of [
      ['volunteer', volunteerFn],
      ['caretaker', caretakerFn],
      ['coordinator', coordinatorFn],
      ['donor', donorFn],
    ] as const) {
      const r = api.root.addResource(name).addResource('{proxy+}');
      const integ = new apigw.LambdaIntegration(f);
      r.addMethod('GET', integ, authed);
      r.addMethod('POST', integ, authed);
    }
    if (waWebhookFn) {
      // Public by design (Meta calls it); every POST must carry Meta's signature, checked in code.
      const hook = api.root.addResource('whatsapp').addResource('webhook');
      const integ = new apigw.LambdaIntegration(waWebhookFn);
      hook.addMethod('GET', integ);
      hook.addMethod('POST', integ);
      new CfnOutput(this, 'WhatsAppWebhookUrl', { value: `${api.url}whatsapp/webhook` });
      new CfnOutput(this, 'WhatsAppSecretName', { value: (this.node.findChild('WhatsAppCloudApiSecret') as secrets.Secret).secretName });
    }

    // ---------- WAF on the public API: generous IP limits (CGNAT), managed rules ----------
    const waf = new wafv2.CfnWebACL(this, 'ApiWaf', {
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'wrd-waf', sampledRequestsEnabled: false },
      rules: [
        {
          name: 'report-rate-limit',
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 2000, // per 5 minutes per IP. Generous on purpose: Indian carriers put many users behind one IP.
              aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'STARTS_WITH',
                  searchString: '/v1/reports',
                  textTransformations: [{ priority: 0, type: 'NONE' }],
                },
              },
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'wrd-report-rate', sampledRequestsEnabled: false },
        },
        {
          name: 'aws-common',
          priority: 1,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesCommonRuleSet' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'wrd-common', sampledRequestsEnabled: false },
        },
        {
          name: 'aws-bad-inputs',
          priority: 2,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesKnownBadInputsRuleSet' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'wrd-bad-inputs', sampledRequestsEnabled: false },
        },
        {
          // Meta posts from a few servers, so this is loose; a blocked delivery is retried by Meta, not lost.
          // Forged posts are refused by the signature check in code; this caps how fast anyone can try.
          name: 'webhook-rate-limit',
          priority: 3,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 1000, // per 5 minutes per IP
              aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'STARTS_WITH',
                  searchString: '/v1/whatsapp/webhook',
                  textTransformations: [{ priority: 0, type: 'NONE' }],
                },
              },
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'wrd-webhook-rate', sampledRequestsEnabled: false },
        },
      ],
    });
    new wafv2.CfnWebACLAssociation(this, 'ApiWafAssoc', { resourceArn: api.deploymentStage.stageArn, webAclArn: waf.attrArn });

    // ---------- Monitoring ----------
    const alerts = new sns.Topic(this, 'OpsAlerts', { displayName: 'Winter Relief Dispatch ops alerts', masterKey: key });
    const alarm = (id: string, metric: cloudwatch.IMetric) =>
      new cloudwatch.Alarm(this, id, { metric, threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING }).addAlarmAction(
        new cwActions.SnsAction(alerts),
      );
    alarm('WorkflowFailures', machine.metricFailed({ period: Duration.minutes(5) }));
    for (const [id, f] of Object.entries({ blurFn, triageFn, publicFn, volunteerFn })) alarm(`${id}Errors`, f.metricErrors({ period: Duration.minutes(5) }));
    if (whatsappFn) alarm('whatsappFnErrors', whatsappFn.metricErrors({ period: Duration.minutes(5) }));

    // ---------- Maps (Amazon Location, rendered with MapLibre). Map tiles only; ticket pins come from the authenticated coordinator API. ----------
    const mapKey = new location.CfnAPIKey(this, 'MapKey', {
      keyName: 'wrd-coordinator-map',
      noExpiry: true,
      restrictions: {
        allowActions: ['geo-maps:GetTile', 'geo-maps:GetStaticMap'],
        allowResources: [`arn:aws:geo-maps:${this.region}::provider/default`],
        allowReferers: origins.map((o) => `${o}/*`),
      },
    });

    // ---------- Outputs (feed these into web/.env.production) ----------
    new CfnOutput(this, 'MapKeyName', { value: mapKey.keyName, description: 'Read the key value with: aws location describe-key --key-name wrd-coordinator-map' });
    new CfnOutput(this, 'ApiUrl', { value: api.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'AmplifyAppId', { value: web.attrAppId });
    new CfnOutput(this, 'WebUrl', { value: amplifyOrigin });
    new CfnOutput(this, 'TicketsTable', { value: tickets.tableName });
    new CfnOutput(this, 'SupplyTable', { value: supply.tableName });
    new CfnOutput(this, 'VolunteersTable', { value: volunteers.tableName });
    new CfnOutput(this, 'StateMachineArn', { value: machine.stateMachineArn });
    new CfnOutput(this, 'OpsAlertsTopic', { value: alerts.topicArn });
    new CfnOutput(this, 'P0AlertsTopic', { value: p0.topicArn });
    new CfnOutput(this, 'P2AlertsTopic', { value: p2.topicArn });
  }
}
