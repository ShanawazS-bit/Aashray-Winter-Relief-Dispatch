/**
 * Workflow integration: runs the REAL Step Functions definition synthesized by the CDK stack,
 * with a small ASL interpreter, against the real Lambda step handlers (handlers/steps.ts) and
 * in-memory adapters. This catches drift between the deployed state machine, the step
 * handlers' payload contract, and LocalWorkflow (which dev and the other tests use).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Jimp } from 'jimp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DispatchStack } from '../../../infra/lib/dispatch-stack.js';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../../src/adapters/memory/deps.js';
import type { Principal } from '../../src/core/auth.js';
import type { Workflow } from '../../src/core/ports.js';
import { route } from '../../src/core/router.js';

let deps: MemoryDeps;
vi.mock('../../src/adapters/aws/deps.js', () => ({ awsDeps: async () => deps }));
const steps = (await import('../../src/handlers/steps.js')) as unknown as Record<string, (e: unknown) => Promise<unknown>>;

const ACCEPT_MINUTES = 15;
const ist = (h: number) => Date.UTC(2026, 11, 17, h) - 5.5 * 3600_000;
const RANCHI = { lat: 23.3441, lng: 85.3096 };
const vol = (id: string): Principal => ({ userId: id, groups: ['volunteer'] });
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };

// ---------- Load the deployed definition ----------

type State = Record<string, unknown> & { Type: string; Next?: string; End?: boolean };
interface Asl {
  StartAt: string;
  States: Record<string, State>;
  TimeoutSeconds?: number;
}
let asl: Asl;
/** Lambda logical ID -> exported handler name in handlers/steps.ts (from the function's Handler, "index.<name>"). */
const handlerOf = new Map<string, string>();

beforeAll(async () => {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new DispatchStack(app, 'WorkflowTest', {
    env: { region: 'ap-south-1', account: '111111111111' },
    bedrockModelId: 'global.amazon.nova-2-lite-v1:0',
    bedrockFoundationModel: 'amazon.nova-2-lite-v1:0',
    webOrigins: ['http://localhost:5173'],
    handoffCodeDigits: 6,
    acceptWaitMinutes: ACCEPT_MINUTES,
    foodMaxMinutes: 240,
    foodHotMinC: 60,
    foodColdMaxC: 5,
    createGuardrail: false,
  });
  const t = Template.fromStack(stack).toJSON() as { Resources: Record<string, { Type: string; Properties: Record<string, unknown> }> };
  for (const [id, r] of Object.entries(t.Resources)) {
    if (r.Type === 'AWS::Lambda::Function' && typeof r.Properties.Handler === 'string') handlerOf.set(id, r.Properties.Handler.split('.').pop()!);
  }
  const sm = Object.values(t.Resources).find((r) => r.Type === 'AWS::StepFunctions::StateMachine')!;
  const def = sm.Properties.DefinitionString as string | { 'Fn::Join': [string, unknown[]] };
  // Tokens (function ARNs) become their logical IDs so the JSON parses.
  const text =
    typeof def === 'string'
      ? def
      : def['Fn::Join'][1]
          .map((p) => (typeof p === 'string' ? p : ((p as { 'Fn::GetAtt'?: [string] })['Fn::GetAtt']?.[0] ?? 'TOKEN')))
          .join('');
  asl = JSON.parse(text) as Asl;
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
}, 120_000);

// ---------- A minimal ASL interpreter (the subset this definition uses) ----------

const get = (obj: unknown, path: string): unknown =>
  path === '$' ? obj : path.replace(/^\$\./, '').split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj);

function set(obj: Record<string, unknown>, path: string | null | undefined, value: unknown) {
  if (path === null) return obj; // ResultPath null: discard
  if (path === undefined || path === '$') return value as Record<string, unknown>;
  const keys = path.replace(/^\$\./, '').split('.');
  const out = structuredClone(obj);
  let cur = out;
  for (const k of keys.slice(0, -1)) cur = (cur[k] ??= {}) as Record<string, unknown>;
  cur[keys.at(-1)!] = value;
  return out;
}

function resolve(template: unknown, input: unknown, ctx: Record<string, unknown>): unknown {
  if (Array.isArray(template)) return template.map((t) => resolve(t, input, ctx));
  if (!template || typeof template !== 'object') return template;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(template)) {
    if (k.endsWith('.$') && typeof v === 'string') out[k.slice(0, -2)] = v.startsWith('$$.') ? get(ctx, `$.${v.slice(3)}`) : get(input, v);
    else out[k] = resolve(v, input, ctx);
  }
  return out;
}

class TaskTimeout extends Error {
  name = 'States.Timeout';
}

/** Workflow port backed by the ASL interpreter. Accepts call sendSuccess with the stored token. */
class AslWorkflow implements Workflow {
  waits = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  visited: string[] = [];
  invocations: { handler: string; payload: Record<string, unknown> }[] = [];
  lastRun: Promise<string> = Promise.resolve('');
  /** Settles when the run either ends or parks at a waitForTaskToken state. */
  parked: Promise<void> = Promise.resolve();
  private park = () => {};

  async start(ticketId: string, _attempt: number, resume: boolean) {
    this.parked = new Promise((r) => (this.park = r));
    this.lastRun = this.run({ ticketId, resume }).finally(() => this.park());
  }

  async sendSuccess(taskToken: string) {
    const w = this.waits.get(taskToken);
    if (!w) throw new Error('TaskTimedOut');
    this.waits.delete(taskToken);
    w.resolve();
  }

  /** Fire the AwaitAccept TimeoutSeconds now. */
  timeoutAll() {
    for (const [tok, w] of [...this.waits]) {
      this.waits.delete(tok);
      w.reject(new TaskTimeout('timeout'));
    }
  }

  private async run(input0: Record<string, unknown>): Promise<string> {
    let name = asl.StartAt;
    let input: Record<string, unknown> = input0;
    for (let guard = 0; guard < 50; guard++) {
      const s = asl.States[name]!;
      this.visited.push(name);
      if (s.Type === 'Succeed' || s.Type === 'Fail') return name;
      if (s.Type === 'Choice') {
        const choices = s.Choices as { Variable: string; BooleanEquals?: boolean; StringEquals?: string; Next: string }[];
        const hit = choices.find((c) => {
          const v = get(input, c.Variable);
          return ('BooleanEquals' in c && v === c.BooleanEquals) || ('StringEquals' in c && v === c.StringEquals);
        });
        name = hit?.Next ?? (s.Default as string);
        continue;
      }
      if (s.Type !== 'Task') throw new Error(`unsupported state type ${s.Type}`);
      const params = s.Parameters as { FunctionName: string; Payload: unknown };
      const handler = handlerOf.get(params.FunctionName);
      if (!handler || !steps[handler]) throw new Error(`no handler for ${params.FunctionName}`);
      const waitForToken = String(s.Resource).endsWith('.waitForTaskToken');
      const token = waitForToken ? `tok-${randomUUID()}` : undefined;
      const payload = resolve(params.Payload, input, { Task: { Token: token } }) as Record<string, unknown>;
      this.invocations.push({ handler, payload });
      try {
        let result: unknown;
        if (waitForToken) {
          const done = new Promise<void>((res, rej) => this.waits.set(token!, { resolve: res, reject: rej }));
          await steps[handler]!(payload);
          this.park();
          await done;
          result = {};
        } else {
          result = { Payload: await steps[handler]!(payload) };
        }
        const selected = s.ResultSelector ? resolve(s.ResultSelector, result, {}) : result;
        input = set(input, s.ResultPath as string | null | undefined, selected);
      } catch (e) {
        const catcher = (s.Catch as { ErrorEquals: string[]; ResultPath?: string; Next: string }[] | undefined)?.find(
          (c) => c.ErrorEquals.includes('States.ALL') || c.ErrorEquals.includes((e as Error).name),
        );
        if (!catcher) throw e;
        // Lambda reports a thrown error's name as the error type.
        input = set(input, catcher.ResultPath, { Error: (e as Error).name, Cause: 'redacted' });
        name = catcher.Next;
        continue;
      }
      if (s.End) return name;
      name = s.Next!;
    }
    throw new Error('state machine did not terminate');
  }
}

// ---------- Harness ----------

let JPEG: Uint8Array;
let clock: ManualClock;
let wf: AslWorkflow;

beforeEach(() => {
  clock = new ManualClock(ist(14));
  deps = makeMemoryDeps({ clock });
  wf = new AslWorkflow();
  (deps as { workflow: Workflow }).workflow = wf;
});

const call = (method: string, path: string, body: Record<string, unknown> = {}, principal?: Principal) => route(deps, { method, path, body, principal, headers: {} });

async function report(opts: { childConcern?: boolean } = {}) {
  const reportId = randomUUID();
  await call('POST', '/reports/upload', { reportId });
  await deps.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
  await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now(), childConcern: opts.childConcern ?? false });
  await wf.parked;
  return reportId;
}

describe('deployed state machine definition', () => {
  it('waits for a team with the configured escalation timer', () => {
    const wait = Object.values(asl.States).find((s) => String(s.Resource).endsWith('.waitForTaskToken'))!;
    expect(wait.TimeoutSeconds).toBe(ACCEPT_MINUTES * 60);
  });

  it('every step Task catches all errors into Escalate', () => {
    for (const [name, s] of Object.entries(asl.States)) {
      if (s.Type !== 'Task' || name === 'Escalate') continue;
      expect(s.Catch, name).toEqual([expect.objectContaining({ ErrorEquals: ['States.ALL'], Next: 'Escalate', ResultPath: '$.error' })]);
    }
  });

  it('payloads carry only the ticket id (plus token or error): no location, image keys or identities', () => {
    for (const s of Object.values(asl.States)) {
      if (s.Type !== 'Task') continue;
      const keys = Object.keys((s.Parameters as { Payload: Record<string, unknown> }).Payload).map((k) => k.replace(/\.\$$/, ''));
      expect(keys.every((k) => ['ticketId', 'taskToken', 'error'].includes(k)), keys.join()).toBe(true);
    }
  });

  it('every Lambda the definition calls is a real export of handlers/steps.ts', () => {
    for (const s of Object.values(asl.States)) {
      if (s.Type !== 'Task') continue;
      const h = handlerOf.get((s.Parameters as { FunctionName: string }).FunctionName);
      expect(h && typeof steps[h]).toBe('function');
    }
  });
});

describe('running the deployed definition against the real step handlers', () => {
  it('day happy path: Blur → Triage → Match → AwaitAccept, then an accept completes the run', async () => {
    const id = await report();
    expect(wf.visited).toEqual(['Resume?', 'Blur', 'Blurred?', 'Triage', 'Triaged?', 'Match', 'Matched?', 'AwaitAccept']);
    const awaitCall = wf.invocations.find((i) => i.handler === 'awaitAccept')!;
    expect(awaitCall.payload).toEqual({ ticketId: id, taskToken: expect.stringMatching(/^tok-/) });
    expect((await deps.repo.getTicket(id))!.taskToken).toBe(awaitCall.payload.taskToken);

    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-asha'))).body).toMatchObject({ status: 'assigned' });
    expect(await wf.lastRun).toBe('Done');
    expect((await deps.repo.getTicket(id))!.status).toBe('assigned');
  });

  it('no team in time: the wait timeout escalates with NO_TEAM_IN_TIME and releases the hold', async () => {
    const id = await report();
    wf.timeoutAll();
    expect(await wf.lastRun).toBe('Escalated');
    expect(wf.invocations.at(-1)).toEqual({ handler: 'escalate', payload: { ticketId: id, error: { Error: 'States.Timeout', Cause: 'redacted' } } });
    expect(await deps.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'NO_TEAM_IN_TIME' });
    expect(deps.repo.holds.has(id)).toBe(false);
  });

  it('an accept after the timeout is refused (the token is gone)', async () => {
    const id = await report();
    wf.timeoutAll();
    await wf.lastRun;
    expect((await call('POST', `/volunteer/tickets/${id}/accept`, {}, vol('vol-fake-asha'))).status).toBe(409);
  });

  it('model unavailable: the thrown StepError name reaches Escalate as the reason', async () => {
    deps.triageModel.fail = true;
    const id = await report();
    expect(await wf.lastRun).toBe('Escalated');
    expect(await deps.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'TRIAGE_UNAVAILABLE' });
  });

  it('blur failure stops before triage: Bedrock never sees an unblurred image', async () => {
    deps.detector.fail = true;
    const id = await report();
    expect(wf.visited).not.toContain('Triage');
    expect(await deps.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'BLUR_FAILED' });
  });

  it('safeguarding stops at Triage and never reaches dispatch', async () => {
    const id = await report({ childConcern: true });
    expect(await wf.lastRun).toBe('Done');
    expect(wf.visited).not.toContain('Match');
    expect(wf.visited).not.toContain('AwaitAccept');
    expect(await deps.repo.getTicket(id)).toMatchObject({ status: 'escalated', escalationReason: 'SAFEGUARDING', queue: 'P0' });
  });

  it('coordinator requeue resumes at Match (no second blur or triage)', async () => {
    deps.triageModel.fail = true;
    const id = await report();
    await wf.lastRun;
    deps.triageModel.fail = false;
    wf.visited = [];
    expect((await call('POST', `/coordinator/tickets/${id}/requeue`, { headcount: 2, urgency: 2 }, COORD)).status).toBe(200);
    await wf.parked;
    expect(wf.visited).toEqual(['Resume?', 'Match', 'Matched?', 'AwaitAccept']);
  });
});

describe('LocalWorkflow (used by dev and the other tests) agrees with the deployed definition', () => {
  const scenarios: [string, (d: MemoryDeps) => void, { childConcern?: boolean }][] = [
    ['happy path', () => {}, {}],
    ['model unavailable', (d) => (d.triageModel.fail = true), {}],
    ['invalid model output', (d) => (d.triageModel.text = '{"headcount":2}'), {}],
    ['blur failure', (d) => (d.detector.fail = true), {}],
    ['child flagged', () => {}, { childConcern: true }],
    ['no supply', (d) => d.repo.supply.clear(), {}],
    [
      'unexpected crash in a step (database down)',
      (d) => {
        d.repo.listSupplyInZones = async () => {
          throw new TypeError('ddb down');
        };
      },
      {},
    ],
  ];

  for (const [name, arrange, opts] of scenarios) {
    it(name, async () => {
      arrange(deps);
      const viaAsl = await deps.repo.getTicket(await report(opts));

      clock = new ManualClock(ist(14));
      deps = makeMemoryDeps({ clock });
      arrange(deps);
      const reportId = randomUUID();
      await call('POST', '/reports/upload', { reportId });
      await deps.images.put(`raw/${reportId}.jpg`, JPEG, 'image/jpeg');
      await call('POST', '/reports', { reportId, statusToken: randomBytes(32).toString('base64url'), ...RANCHI, capturedAt: clock.now(), childConcern: opts.childConcern ?? false });
      await deps.workflow.lastRun;
      const viaLocal = await deps.repo.getTicket(reportId);

      const pick = (t: typeof viaAsl) => ({ status: t?.status, reason: t?.escalationReason, queue: t?.queue, held: !!t?.supplyHold, token: !!t?.taskToken });
      expect(pick(viaLocal)).toEqual(pick(viaAsl));
    });
  }
});
