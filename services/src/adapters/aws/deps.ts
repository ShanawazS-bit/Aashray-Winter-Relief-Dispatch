import { DEFAULT_FOOD_LIMITS } from '../../lib/food.js';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { Deps, Timers, Workflow } from '../../core/ports.js';
import { BedrockTriageModel, LogNotifier, RekognitionDetector, S3ImageStore, SfnWorkflow } from './services.js';
import { AvpSupplyPolicy } from './avpPolicy.js';
import { DynamoRepo } from './dynamoRepo.js';
import { LocationRouteRanker } from './locationRoutes.js';
import { SchedulerTimers } from './schedulerTimers.js';

const env = (k: string) => process.env[k] ?? '';

/** Fails loudly if a function without workflow permissions tries to use it. */
const noWorkflow: Workflow = {
  start: async () => {
    throw new Error('workflow not configured for this function');
  },
  sendSuccess: async () => {
    throw new Error('workflow not configured for this function');
  },
};

const noTimers: Timers = {
  set: async () => {
    throw new Error('timers not configured for this function');
  },
  clear: async () => {
    throw new Error('timers not configured for this function');
  },
};

let cached: Promise<Deps> | undefined;

/** Built once per cold start. Each Lambda only receives the env vars (and IAM grants) it needs. */
export function awsDeps(): Promise<Deps> {
  cached ??= (async () => {
    let pepper = 'unused';
    if (env('PEPPER_SECRET_ARN')) {
      const s = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: env('PEPPER_SECRET_ARN') }));
      pepper = s.SecretString ?? '';
      if (pepper.length < 16) throw new Error('pepper secret missing');
    }
    const guardrail = env('GUARDRAIL_ID') ? { id: env('GUARDRAIL_ID'), version: env('GUARDRAIL_VERSION') || 'DRAFT' } : undefined;
    return {
      repo: new DynamoRepo({
        tickets: env('TICKETS_TABLE'),
        supply: env('SUPPLY_TABLE'),
        volunteers: env('VOLUNTEERS_TABLE'),
        events: env('EVENTS_TABLE'),
      }),
      images: new S3ImageStore(env('BUCKET')),
      detector: new RekognitionDetector(),
      triageModel: new BedrockTriageModel(env('BEDROCK_MODEL_ID'), guardrail),
      workflow: env('STATE_MACHINE_ARN') ? new SfnWorkflow(env('STATE_MACHINE_ARN')) : noWorkflow,
      notifier: new LogNotifier({ P0: env('P0_TOPIC_ARN') || undefined, P2: env('P2_TOPIC_ARN') || undefined }),
      // Only the match function gets POLICY_STORE_ID (and IAM for it); elsewhere a call fails loudly.
      policy: new AvpSupplyPolicy(env('POLICY_STORE_ID')),
      routes: new LocationRouteRanker(),
      timers: env('TIMER_GROUP') ? new SchedulerTimers(env('TIMER_GROUP'), env('TIMER_TARGET_ARN'), env('TIMER_ROLE_ARN')) : noTimers,
      clock: { now: () => Date.now() },
      config: {
        pepper,
        handoffCodeDigits: Number(env('HANDOFF_CODE_DIGITS') || 6),
        maxUploadBytes: 2 * 1024 * 1024,
        acceptWaitMs: Number(env('ACCEPT_WAIT_MS') || 15 * 60_000),
        // PLACEHOLDER limits from cdk.json context (foodMaxMinutes, foodHotMinC, foodColdMaxC).
        food: {
          maxMinutesSinceCooked: Number(env('FOOD_MAX_MINUTES') || DEFAULT_FOOD_LIMITS.maxMinutesSinceCooked),
          hotMinC: Number(env('FOOD_HOT_MIN_C') || DEFAULT_FOOD_LIMITS.hotMinC),
          coldMaxC: Number(env('FOOD_COLD_MAX_C') || DEFAULT_FOOD_LIMITS.coldMaxC),
        },
      },
    };
  })();
  return cached;
}
