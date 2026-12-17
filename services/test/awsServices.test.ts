import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { DetectFacesCommand, DetectLabelsCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ExecutionAlreadyExists, SendTaskSuccessCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogNotifier, RekognitionDetector, S3ImageStore, SfnWorkflow } from '../src/adapters/aws/services.js';
import { BedrockListingModel } from '../src/adapters/aws/whatsapp.js';

const opts = { region: 'ap-south-1', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret' } };
const s3m = mockClient(S3Client);
const rkm = mockClient(RekognitionClient);
const brm = mockClient(BedrockRuntimeClient);
const sfnm = mockClient(SFNClient);
const smm = mockClient(SecretsManagerClient);

beforeEach(() => {
  for (const m of [s3m, rkm, brm, sfnm, smm]) m.reset();
});

describe('S3ImageStore', () => {
  const store = () => new S3ImageStore('bucket', new S3Client(opts));

  it('gets, puts and deletes by key in its own bucket', async () => {
    s3m.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => new Uint8Array([1, 2]) } as never });
    expect(await store().get('blurred/a.jpg')).toEqual(new Uint8Array([1, 2]));
    await store().put('blurred/a.jpg', new Uint8Array([3]), 'image/jpeg');
    await store().delete('raw/a.jpg');
    expect(s3m.commandCalls(PutObjectCommand)[0]!.args[0].input).toMatchObject({ Bucket: 'bucket', Key: 'blurred/a.jpg', ContentType: 'image/jpeg' });
    expect(s3m.commandCalls(DeleteObjectCommand)[0]!.args[0].input).toEqual({ Bucket: 'bucket', Key: 'raw/a.jpg' });
  });

  it('exists() is false only for not-found, and rethrows other errors', async () => {
    s3m.on(HeadObjectCommand).resolvesOnce({}).rejectsOnce(Object.assign(new Error('nf'), { name: 'NotFound' }));
    expect(await store().exists('k')).toBe(true);
    expect(await store().exists('k')).toBe(false);
    s3m.on(HeadObjectCommand).rejects(Object.assign(new Error('x'), { name: 'Unknown', $metadata: { httpStatusCode: 404 } }));
    expect(await store().exists('k')).toBe(false);
    s3m.on(HeadObjectCommand).rejects(Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }));
    await expect(store().exists('k')).rejects.toThrow('denied');
  });

  it('presigned upload is a POST policy that caps size and forces JPEG', async () => {
    const { url, fields } = await store().presignUpload('raw/r1.jpg', 2048);
    expect(url).toContain('bucket');
    expect(fields).toMatchObject({ key: 'raw/r1.jpg', 'Content-Type': 'image/jpeg' });
    const policy = JSON.parse(Buffer.from(fields.Policy!, 'base64').toString());
    expect(policy.conditions).toContainEqual(['content-length-range', 1, 2048]);
    expect(policy.conditions).toContainEqual(['starts-with', '$Content-Type', 'image/jpeg']);
    const ttlMs = Date.parse(policy.expiration) - Date.now();
    expect(ttlMs).toBeLessThanOrEqual(300_000);
  });

  it('never presigns a view of a raw (unblurred) image', async () => {
    await expect(store().presignView('raw/r1.jpg')).rejects.toThrow('never shown');
    const url = await store().presignView('blurred/r1.jpg');
    expect(url).toContain('blurred/r1.jpg');
    expect(url).toContain('X-Amz-Expires=300');
  });
});

describe('RekognitionDetector', () => {
  it('asks only for Person labels and unions face and person boxes', async () => {
    rkm.on(DetectFacesCommand).resolves({ FaceDetails: [{ BoundingBox: { Left: 0.1, Top: 0.2, Width: 0.1, Height: 0.1 } }, { BoundingBox: { Width: 0 } }] });
    rkm.on(DetectLabelsCommand).resolves({
      Labels: [{ Name: 'Person', Instances: [{ BoundingBox: { Width: 0.3, Height: 0.6 } }, {}] }, { Name: 'Person' }],
    });
    const r = await new RekognitionDetector(new RekognitionClient(opts)).detect(new Uint8Array([9]));
    expect(r.faces).toEqual([{ left: 0.1, top: 0.2, width: 0.1, height: 0.1 }]);
    expect(r.people).toEqual([{ left: 0, top: 0, width: 0.3, height: 0.6 }]);
    expect(rkm.commandCalls(DetectLabelsCommand)[0]!.args[0].input).toMatchObject({
      Features: ['GENERAL_LABELS'],
      Settings: { GeneralLabels: { LabelInclusionFilters: ['Person'] } },
    });
  });

  it('returns empty lists when nothing is found', async () => {
    rkm.on(DetectFacesCommand).resolves({});
    rkm.on(DetectLabelsCommand).resolves({});
    expect(await new RekognitionDetector(new RekognitionClient(opts)).detect(new Uint8Array())).toEqual({ faces: [], people: [] });
  });
});

describe('BedrockListingModel (WhatsApp voice notes only)', () => {
  it('sends the transcript as untrusted data at temperature 0 and joins the text output', async () => {
    brm.on(ConverseCommand).resolves({ stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: '{"a":' }, { text: '1}' }] } } });
    const out = await new BedrockListingModel('global.amazon.nova-2-lite-v1:0', undefined, new BedrockRuntimeClient(opts)).extract('forty meals', ['[FAKE] Ratu Road kitchen']);
    expect(out).toBe('{"a":1}');
    const input = brm.commandCalls(ConverseCommand)[0]!.args[0].input;
    expect(input.modelId).toBe('global.amazon.nova-2-lite-v1:0');
    expect(input.inferenceConfig).toEqual({ maxTokens: 300, temperature: 0 });
    expect(input.guardrailConfig).toBeUndefined();
    expect(JSON.stringify(input.messages)).toContain('untrusted');
  });

  it('applies the guardrail when configured and returns empty output if it intervenes', async () => {
    brm.on(ConverseCommand).resolves({ stopReason: 'guardrail_intervened', output: { message: { role: 'assistant', content: [{ text: 'blocked' }] } } });
    const m = new BedrockListingModel('m', { id: 'g1', version: '2' }, new BedrockRuntimeClient(opts));
    expect(await m.extract('x', [])).toBe('');
    expect(brm.commandCalls(ConverseCommand)[0]!.args[0].input.guardrailConfig).toEqual({ guardrailIdentifier: 'g1', guardrailVersion: '2' });
  });
});

describe('SfnWorkflow', () => {
  const wf = () => new SfnWorkflow('arn:sm', new SFNClient(opts));

  it('names executions ticketId-attempt so a retried start is idempotent', async () => {
    sfnm.on(StartExecutionCommand).rejects(new ExecutionAlreadyExists({ message: 'exists', $metadata: {} }));
    await expect(wf().start('t1', 2, true)).resolves.toBeUndefined();
    expect(sfnm.commandCalls(StartExecutionCommand)[0]!.args[0].input).toEqual({
      stateMachineArn: 'arn:sm',
      name: 't1-2',
      input: JSON.stringify({ ticketId: 't1', resume: true }),
    });
  });

  it('rethrows other start errors', async () => {
    sfnm.on(StartExecutionCommand).rejects(new Error('throttled'));
    await expect(wf().start('t1', 1, false)).rejects.toThrow('throttled');
  });

  it('sends task success with JSON output', async () => {
    sfnm.on(SendTaskSuccessCommand).resolves({});
    await wf().sendSuccess('tok', { team: ['a'] });
    expect(sfnm.commandCalls(SendTaskSuccessCommand)[0]!.args[0].input).toEqual({ taskToken: 'tok', output: '{"team":["a"]}' });
  });
});

describe('LogNotifier (mock, no SMS)', () => {
  it('resolves without sending anything', async () => {
    await expect(new LogNotifier().notifyNewTicket(['v1', 'v2'], 't1')).resolves.toBeUndefined();
  });
});

describe('awsDeps', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    vi.resetModules();
    process.env.AWS_REGION = 'ap-south-1';
    process.env.AWS_ACCESS_KEY_ID = 'AKIDTEST';
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
    delete process.env.PEPPER_SECRET_ARN;
    delete process.env.STATE_MACHINE_ARN;
  });
  afterEach(() => {
    process.env = { ...saved };
  });
  const load = async () => (await import('../src/adapters/aws/deps.js')).awsDeps;

  it('loads the pepper from Secrets Manager once per cold start', async () => {
    process.env.PEPPER_SECRET_ARN = 'arn:secret';
    smm.on(GetSecretValueCommand).resolves({ SecretString: 'a-long-enough-pepper-value' });
    const awsDeps = await load();
    const d = await awsDeps();
    expect(d.config.pepper).toBe('a-long-enough-pepper-value');
    expect(await awsDeps()).toBe(d);
    expect(smm.commandCalls(GetSecretValueCommand)).toHaveLength(1);
  });

  it('refuses to start with a short or missing pepper', async () => {
    process.env.PEPPER_SECRET_ARN = 'arn:secret';
    smm.on(GetSecretValueCommand).resolves({ SecretString: 'short' });
    await expect((await load())()).rejects.toThrow('pepper secret missing');
  });

  it('functions without a state machine get a workflow that fails loudly', async () => {
    const d = await (await load())();
    await expect(d.workflow.start('t', 1, false)).rejects.toThrow('workflow not configured');
    await expect(d.workflow.sendSuccess('tok', {})).rejects.toThrow('workflow not configured');
  });

  it('reads code length and accept wait from env, with defaults', async () => {
    expect((await (await load())()).config).toMatchObject({ handoffCodeDigits: 6, acceptWaitMs: 15 * 60_000, maxUploadBytes: 2 * 1024 * 1024 });
    vi.resetModules();
    process.env.HANDOFF_CODE_DIGITS = '4';
    process.env.ACCEPT_WAIT_MS = '1000';
    process.env.STATE_MACHINE_ARN = 'arn:sm';
    const d = await (await load())();
    expect(d.config).toMatchObject({ handoffCodeDigits: 4, acceptWaitMs: 1000 });
    expect(d.workflow).toBeInstanceOf((await import('../src/adapters/aws/services.js')).SfnWorkflow);
  });
});
