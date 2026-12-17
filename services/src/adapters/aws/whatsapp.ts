import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime';
import { GetWhatsAppMessageMediaCommand, SendWhatsAppMessageCommand, SocialMessagingClient } from '@aws-sdk/client-socialmessaging';
import { voicePrompt } from '../../lib/voice.js';
import type { ListingModel, Messenger } from '../../core/ports.js';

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
