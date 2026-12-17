/**
 * WhatsApp front door (pure). AWS End User Messaging Social publishes each Meta webhook to SNS:
 * an AWS header plus `whatsAppWebhookEntry`, the Meta payload as a JSON string. Everything in it
 * is untrusted input from the public.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isValidLatLng } from './geo.js';

export type Inbound =
  | { id: string; from: string; kind: 'text'; text: string }
  | { id: string; from: string; kind: 'image' | 'audio'; mediaId: string }
  | { id: string; from: string; kind: 'location'; lat: number; lng: number; pinName?: string }
  /** type: Meta's message type word only (e.g. unsupported, sticker), for the log; never content. */
  | { id: string; from: string; kind: 'other'; type?: string };

const WA_ID = /^\d{8,15}$/;
const MEDIA_ID = /^[A-Za-z0-9]{1,100}$/;
const MSG_ID = /^[A-Za-z0-9._=+/-]{1,200}$/;

const clean = (s: string, max: number) => [...s].filter((ch) => ch >= ' ' && ch !== '<' && ch !== '>').join('').trim().slice(0, max);

/** Incoming messages only; delivery statuses and anything malformed are dropped. */
export function parseWhatsAppEvent(snsMessage: string): Inbound[] {
  let entry: unknown;
  try {
    entry = JSON.parse((JSON.parse(snsMessage) as { whatsAppWebhookEntry?: string }).whatsAppWebhookEntry ?? '');
  } catch {
    return [];
  }
  const out: Inbound[] = [];
  for (const change of (entry as { changes?: { value?: { messages?: unknown[] } }[] })?.changes ?? []) {
    for (const raw of change.value?.messages ?? []) {
      const m = raw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- validated field by field below
      if (typeof m.from !== 'string' || !WA_ID.test(m.from) || typeof m.id !== 'string' || !MSG_ID.test(m.id)) continue;
      const base = { id: m.id, from: `+${m.from}` };
      if (m.type === 'text' && typeof m.text?.body === 'string') out.push({ ...base, kind: 'text', text: clean(m.text.body, 500) });
      else if ((m.type === 'image' || m.type === 'audio') && typeof m[m.type]?.id === 'string' && MEDIA_ID.test(m[m.type].id)) {
        out.push({ ...base, kind: m.type, mediaId: m[m.type].id });
      } else if (m.type === 'location' && isValidLatLng(Number(m.location?.latitude), Number(m.location?.longitude))) {
        const pinName = typeof m.location.name === 'string' ? clean(m.location.name, 80) : '';
        out.push({ ...base, kind: 'location', lat: Number(m.location.latitude), lng: Number(m.location.longitude), ...(pinName ? { pinName } : {}) });
      } else out.push({ ...base, kind: 'other', type: String(m.type ?? '').replace(/[^a-z_]/g, '').slice(0, 20) });
    }
  }
  return out;
}

/**
 * Direct Meta Cloud API webhook: `X-Hub-Signature-256: sha256=<hex HMAC of the raw body, app secret>`.
 * Checked on the exact bytes received, before parsing, in constant time.
 */
export function verifyMetaSignature(rawBody: Uint8Array, header: string | undefined, appSecret: string): boolean {
  if (!appSecret || !header?.startsWith('sha256=')) return false;
  const got = Buffer.from(header.slice(7), 'hex');
  const want = createHmac('sha256', appSecret).update(rawBody).digest();
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Re-wrap a verified Cloud API webhook body in the AWS End User Messaging Social event shape, so one
 * consumer (`parseWhatsAppEvent`) serves both. Only changes for our own number are kept.
 */
export function cloudApiToEvents(body: unknown, phoneNumberId: string): string[] {
  const b = body as { object?: string; entry?: { changes?: { value?: { metadata?: { phone_number_id?: string } } }[] }[] };
  if (b?.object !== 'whatsapp_business_account') return [];
  return (b.entry ?? [])
    .map((e) => ({ ...e, changes: (e.changes ?? []).filter((c) => c.value?.metadata?.phone_number_id === phoneNumberId) }))
    .filter((e) => e.changes.length > 0)
    .map((e) => JSON.stringify({ whatsAppWebhookEntry: JSON.stringify(e) }));
}

/** A citizen asks about a child (or the Hindi word) by typing it: the report goes to safeguarding. */
export const CHILD_WORDS = /\b(child|children|kid|minor|baby)\b|बच्च/i;
export const STATUS_WORDS = /^\s*(status|स्थिति)\s*$/i;

export const TEXT = {
  greeting: [
    'RaahatSetu winter relief. In an emergency call 112 now.',
    'To report someone sleeping out in the cold: send a photo, then share your location pin (📎 > Location).',
    'If a child may be involved, type CHILD. Type STATUS any time to check your report.',
  ].join('\n'),
  needLocation: 'Got the photo. Now share your location pin (📎 > Location). Call 112 in an emergency.',
  needPhoto: 'Got the location. Now send a photo. Faces are blurred before anyone sees it.',
  received: 'Received. A coordinator team is on it. We do not share who helps or where. Type STATUS to check.',
  noReport: 'No report from this number yet. Send a photo and your location pin.',
  howTo: 'To report someone sleeping out in the cold: send a photo and your location pin (📎 > Location). Call 112 in an emergency.',
  // Meta's Cloud API delivers live location, stickers and the like as "unsupported", with no content.
  unsupported: 'We could not read that. Please share your current location (📎 > Location > Send your current location), not live location, or send a normal photo.',
  slowDown: 'Too many messages. Please wait a little. In an emergency call 112.',
  voiceForDonors: 'Voice notes are for registered food donors. To report someone, send a photo and your location pin.',
  registerDonor: (webUrl: string) => `To register as a food donor, sign up at ${webUrl}/donor`,
  donorGreeting: [
    'RaahatSetu food rescue. Send a voice note: how many portions, packed meals or bulk vessels,',
    'the pickup place, and when it is ready if that is later. Then send a photo of the packed trays (for later food, send it when packed).',
  ].join(' '),
  voiceUnclear: 'We could not understand that voice note. Please send it again, slowly, or list it in the app.',
  voiceFailed: 'We could not process that voice note. Please try again later.',
  listOnWeb: (webUrl: string) => `Or list your food at ${webUrl}/donor`,
  needVoice: 'Now send a voice note about the food.',
  needTrayPhoto: 'Send a photo of the packed trays.',
  needPickupPin: 'Share the pickup location pin (📎 > Location).',
  booked: (at: string, held: boolean) =>
    `Booked for ${at}.${held ? ' Space is held at a meal point.' : ''} When the food is packed, send a photo of the trays and we will find a volunteer. Nothing is sent before that.`,
  readySent: 'Thanks, the food is marked ready. We are finding a volunteer and a place that can serve it.',
  bookingClosed: 'That booking has already closed. Send a new voice note to list food.',
  listed: 'Listed. We are finding a volunteer and a place that can serve it. Keep the food safe until pickup.',
  notApproved: 'Your food donor account is waiting for coordinator approval.',
} as const;
