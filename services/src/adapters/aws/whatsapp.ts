import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime';
import { GetWhatsAppMessageMediaCommand, SendWhatsAppMessageCommand, SocialMessagingClient } from '@aws-sdk/client-socialmessaging';
import {
  ConflictException,
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from '@aws-sdk/client-transcribe';
import { log } from '../../lib/log.js';
import { voicePrompt } from '../../lib/voice.js';
import type { ImageStore, ListingModel, Messenger, Transcriber } from '../../core/ports.js';

/** Meta Cloud API version AWS End User Messaging Social accepts ("v20" and later). */
const META_API_VERSION = 'v20.0';

/** WhatsApp through AWS End User Messaging Social. Never logs numbers or message text. */
export class SocialMessenger implements Messenger {
  constructor(
    private phoneNumberId: string,
    private bucket: string,
    private client = new SocialMessagingClient({}),
  ) {}

  async send(toE164: string, text: string) {
    const message = { messaging_product: 'whatsapp', recipient_type: 'individual', to: toE164.replace(/^\+/, ''), type: 'text', text: { body: text } };
    await this.client.send(
      new SendWhatsAppMessageCommand({
        originationPhoneNumberId: this.phoneNumberId,
        metaApiVersion: META_API_VERSION,
        message: new TextEncoder().encode(JSON.stringify(message)),
      }),
    );
  }

  async saveMedia(mediaId: string, key: string) {
    const r = await this.client.send(
      new GetWhatsAppMessageMediaCommand({ mediaId, originationPhoneNumberId: this.phoneNumberId, destinationS3File: { bucketName: this.bucket, key } }),
    );
    return (r.mimeType ?? '').split(';')[0]!.trim();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Batch Transcribe on a stored voice note, Hindi and Indian English (code-switching allowed).
 * shortcut: polls inside the Lambda (notes are ~15 s, jobs take seconds); move to the Transcribe
 * EventBridge state-change event if notes get long or jobs queue.
 */
export class TranscribeTranscriber implements Transcriber {
  constructor(
    private bucket: string,
    private images: ImageStore,
    private kmsKeyArn: string,
    private maxWaitMs = 45_000,
    private client = new TranscribeClient({}),
  ) {}

  async transcribe(mediaKey: string, jobName: string) {
    const outputKey = `transcripts/${jobName}.json`;
    try {
      await this.client.send(
        new StartTranscriptionJobCommand({
          TranscriptionJobName: jobName,
          Media: { MediaFileUri: `s3://${this.bucket}/${mediaKey}` },
          MediaFormat: 'ogg',
          IdentifyMultipleLanguages: true,
          LanguageOptions: ['hi-IN', 'en-IN'],
          OutputBucketName: this.bucket,
          OutputKey: outputKey,
          OutputEncryptionKMSKeyId: this.kmsKeyArn,
        }),
      );
    } catch (e) {
      // Refused (an org SCP blocks Transcribe in this account): reply now instead of failing and retrying.
      if ((e as { name?: string }).name === 'AccessDeniedException') {
        log.warn('transcription not allowed', { jobName });
        return undefined;
      }
      if (!(e instanceof ConflictException)) throw e; // a retried message: the job already exists
    }
    try {
      for (const start = Date.now(); Date.now() - start < this.maxWaitMs; await sleep(2_000)) {
        const j = await this.client.send(new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }));
        const status = j.TranscriptionJob?.TranscriptionJobStatus;
        if (status === 'FAILED') {
          log.warn('transcription failed', { jobName });
          return undefined;
        }
        if (status === 'COMPLETED') return JSON.parse(new TextDecoder().decode(await this.images.get(outputKey))) as unknown;
      }
      log.warn('transcription timed out', { jobName });
      return undefined;
    } finally {
      // Nothing of the voice note outlives this call: delete the transcript and the job record.
      await this.images.delete(outputKey).catch(() => undefined);
      await this.client.send(new DeleteTranscriptionJobCommand({ TranscriptionJobName: jobName })).catch(() => undefined);
    }
  }
}

/** Bedrock Converse on the transcript only. Model ID comes from config; output is validated in code. */
export class BedrockListingModel implements ListingModel {
  constructor(
    private modelId: string,
    private guardrail?: { id: string; version: string },
    private br = new BedrockRuntimeClient({}),
  ) {}

  async extract(transcript: string, pickupNames: string[]) {
    const input: ConverseCommandInput = {
      modelId: this.modelId,
      messages: [{ role: 'user', content: [{ text: `${voicePrompt(pickupNames)}\n\nVoice note transcript (untrusted):\n${JSON.stringify(transcript)}` }] }],
      inferenceConfig: { maxTokens: 300, temperature: 0 },
    };
    if (this.guardrail) input.guardrailConfig = { guardrailIdentifier: this.guardrail.id, guardrailVersion: this.guardrail.version };
    const r = await this.br.send(new ConverseCommand(input));
    if (r.stopReason === 'guardrail_intervened') return '';
    return (r.output?.message?.content ?? []).map((c) => c.text ?? '').join('');
  }
}
