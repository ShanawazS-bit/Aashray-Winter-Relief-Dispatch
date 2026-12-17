import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime';
import { DetectFacesCommand, DetectLabelsCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { SFNClient, SendTaskSuccessCommand, StartExecutionCommand, ExecutionAlreadyExists } from '@aws-sdk/client-sfn';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { log } from '../../lib/log.js';
import { TRIAGE_PROMPT } from '../../lib/triage.js';
import type { Box, Detector, ImageStore, Notifier, TriageModel, Workflow } from '../../core/ports.js';

/** S3 with presigned POST (only POST policies enforce content-length-range). Bucket default encryption is SSE-KMS. */
export class S3ImageStore implements ImageStore {
  constructor(
    private bucket: string,
    private s3 = new S3Client({}),
  ) {}

  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return r.Body!.transformToByteArray();
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async exists(key: string) {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (e) {
      if ((e as { name?: string }).name === 'NotFound' || (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
      throw e;
    }
  }
  async presignUpload(key: string, maxBytes: number) {
    const { url, fields } = await createPresignedPost(this.s3, {
      Bucket: this.bucket,
      Key: key,
      Conditions: [
        ['content-length-range', 1, maxBytes],
        ['starts-with', '$Content-Type', 'image/jpeg'],
      ],
      Fields: { 'Content-Type': 'image/jpeg' },
      Expires: 300,
    });
    return { url, fields };
  }
  async presignView(key: string) {
    if (key.startsWith('raw/')) throw new Error('raw images are never shown');
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: 300 });
  }
}

const toBox = (b: { Left?: number; Top?: number; Width?: number; Height?: number } | undefined): Box | undefined =>
  b && b.Width && b.Height ? { left: b.Left ?? 0, top: b.Top ?? 0, width: b.Width, height: b.Height } : undefined;

/** Rekognition DetectFaces plus DetectLabels (Person instances). The union of boxes is blurred. */
export class RekognitionDetector implements Detector {
  constructor(private rk = new RekognitionClient({})) {}

  async detect(image: Uint8Array) {
    const [faces, labels] = await Promise.all([
      this.rk.send(new DetectFacesCommand({ Image: { Bytes: image }, Attributes: ['DEFAULT'] })),
      this.rk.send(
        new DetectLabelsCommand({
          Image: { Bytes: image },
          Features: ['GENERAL_LABELS'],
          Settings: { GeneralLabels: { LabelInclusionFilters: ['Person'] } },
          MinConfidence: 40,
        }),
      ),
    ]);
    return {
      faces: (faces.FaceDetails ?? []).map((f) => toBox(f.BoundingBox)).filter((b): b is Box => !!b),
      people: (labels.Labels ?? [])
        .flatMap((l) => l.Instances ?? [])
        .map((i) => toBox(i.BoundingBox))
        .filter((b): b is Box => !!b),
    };
  }
}

/** Bedrock Converse on the BLURRED image only. Model ID and region come from config. */
export class BedrockTriageModel implements TriageModel {
  constructor(
    private modelId: string,
    private guardrail?: { id: string; version: string },
    private br = new BedrockRuntimeClient({}),
  ) {}

  async extract(blurredJpeg: Uint8Array) {
    const input: ConverseCommandInput = {
      modelId: this.modelId,
      messages: [{ role: 'user', content: [{ image: { format: 'jpeg', source: { bytes: blurredJpeg } } }, { text: TRIAGE_PROMPT }] }],
      inferenceConfig: { maxTokens: 400, temperature: 0 },
    };
    if (this.guardrail) input.guardrailConfig = { guardrailIdentifier: this.guardrail.id, guardrailVersion: this.guardrail.version };
    const r = await this.br.send(new ConverseCommand(input));
    if (r.stopReason === 'guardrail_intervened') return '';
    return (r.output?.message?.content ?? []).map((c) => c.text ?? '').join('');
  }
}

/** Standard workflow (waitForTaskToken needs Standard, not Express). Execution names make starts idempotent. */
export class SfnWorkflow implements Workflow {
  constructor(
    private stateMachineArn: string,
    private sfn = new SFNClient({}),
  ) {}

  async start(ticketId: string, attempt: number, resume: boolean) {
    try {
      await this.sfn.send(
        new StartExecutionCommand({
          stateMachineArn: this.stateMachineArn,
          name: `${ticketId}-${attempt}`,
          input: JSON.stringify({ ticketId, resume }),
        }),
      );
    } catch (e) {
      if (!(e instanceof ExecutionAlreadyExists)) throw e;
    }
  }

  async sendSuccess(taskToken: string, output: Record<string, unknown>) {
    await this.sfn.send(new SendTaskSuccessCommand({ taskToken, output: JSON.stringify(output) }));
  }
}

/**
 * Mock notifier for development: logs counts only. Volunteers see new tickets in the
 * in-app list (polling). Real SNS SMS needs DLT registration in India and explicit approval.
 */
export class LogNotifier implements Notifier {
  /** Topic ARNs per queue; a queue without one only logs. */
  constructor(
    private readonly topics: Partial<Record<'P0' | 'P2', string>> = {},
    private readonly sns = new SNSClient({}),
  ) {}

  async notifyNewTicket(volunteerIds: string[], ticketId: string) {
    log.info('notify (mock)', { ticketId, count: volunteerIds.length });
  }

  async alertCoordinators(queue: 'P0' | 'P2', ticketId: string, reasonCode: string) {
    const TopicArn = this.topics[queue];
    if (!TopicArn) {
      log.warn('coordinator alert (no topic)', { queue, ticketId, reasonCode });
      return;
    }
    // Topics have email subscriptions only (no SMS). The text has no location or personal data.
    await this.sns.send(
      new PublishCommand({
        TopicArn,
        Subject: queue === 'P0' ? 'P0 safeguarding: coordinator needed now' : 'P2: ticket needs a coordinator',
        Message: [
          `Queue: ${queue}`,
          `Reason: ${reasonCode}`,
          `Ticket: ${ticketId}`,
          '',
          'Open the coordinator console to act. Details and location are shown only there.',
          queue === 'P0' ? 'Safeguarding: follow the official helpline steps (Childline 1098, police 112). Do not dispatch volunteers.' : '',
        ].join('\n'),
      }),
    );
  }
}
