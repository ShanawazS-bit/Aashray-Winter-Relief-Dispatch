import type { SNSEvent } from 'aws-lambda';
import { awsDeps } from '../adapters/aws/deps.js';
import { handleWhatsApp } from '../core/whatsapp.js';
import { parseWhatsAppEvent } from '../lib/whatsapp.js';

/**
 * Inbound WhatsApp messages (End User Messaging Social event destination → SNS → here).
 * A throw makes SNS retry; handling is idempotent per message id.
 */
export const handler = async (event: SNSEvent) => {
  const deps = await awsDeps();
  for (const record of event.Records) {
    for (const m of parseWhatsAppEvent(record.Sns.Message)) await handleWhatsApp(deps, m);
  }
};
