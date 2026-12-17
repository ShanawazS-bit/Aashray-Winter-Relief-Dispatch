import { timingSafeEqual } from 'node:crypto';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { cloudApiSecret } from '../adapters/aws/whatsappCloud.js';
import { log } from '../lib/log.js';
import { cloudApiToEvents, verifyMetaSignature } from '../lib/whatsapp.js';

const secret = cloudApiSecret(process.env.WA_SECRET_ARN ?? '');
const sns = new SNSClient({});
const text = (statusCode: number, body = ''): APIGatewayProxyResult => ({ statusCode, headers: { 'content-type': 'text/plain' }, body });
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Meta Cloud API webhook. GET is Meta's one-time subscription check and changes nothing. POST is
 * checked against the app secret, then handed to the WhatsApp Lambda through the inbound topic
 * (the same event shape End User Messaging Social uses), so Meta gets its 200 at once.
 */
export async function handleWebhook(
  event: Pick<APIGatewayProxyEvent, 'httpMethod' | 'headers' | 'body' | 'isBase64Encoded' | 'queryStringParameters'>,
  deps = { secret, publish: async (message: string) => void (await sns.send(new PublishCommand({ TopicArn: process.env.INBOUND_TOPIC_ARN, Message: message }))) },
): Promise<APIGatewayProxyResult> {
  const s = await deps.secret();
  if (event.httpMethod === 'GET') {
    const q = event.queryStringParameters ?? {};
    const challenge = q['hub.challenge'] ?? '';
    const ok = q['hub.mode'] === 'subscribe' && same(q['hub.verify_token'] ?? '', s.verifyToken) && /^[A-Za-z0-9_-]{1,200}$/.test(challenge);
    return ok ? text(200, challenge) : text(403);
  }
  if (event.httpMethod !== 'POST') return text(405);

  const raw = Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8');
  const sig = Object.entries(event.headers ?? {}).find(([k]) => k.toLowerCase() === 'x-hub-signature-256')?.[1];
  if (!verifyMetaSignature(raw, sig, s.appSecret)) {
    log.warn('whatsapp webhook: bad signature');
    return text(401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return text(400);
  }
  for (const m of cloudApiToEvents(body, process.env.META_PHONE_NUMBER_ID ?? '')) await deps.publish(m);
  return text(200);
}

export const handler = (event: APIGatewayProxyEvent) => handleWebhook(event);
