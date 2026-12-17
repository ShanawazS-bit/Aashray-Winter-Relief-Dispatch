/**
 * WhatsApp front door. Citizens report a sighting (photo + location pin); approved donors list
 * food (voice note + tray photo + pickup). Both end in the same code the app uses: submitReport
 * and postListing, so dedupe, the workflow, blur-first triage and every dispatch rule apply.
 *
 * Privacy: the sender's number is only ever hashed (it is in the event, never stored or logged).
 * Photos reach Meta's servers before we can blur them: an accepted trade-off (see claude.md).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { log } from '../lib/log.js';
import { reporterView, toReporterState } from '../lib/states.js';
import { MIN_BOOK_AHEAD_MS } from '../lib/food.js';
import { heardText, istClock, transcriptText, validateVoiceExtraction } from '../lib/voice.js';
import { CHILD_WORDS, STATUS_WORDS, TEXT, type Inbound } from '../lib/whatsapp.js';
import { HttpError } from './errors.js';
import { markReady, phoneHash, postListing } from './food.js';
import type { ChatSession, Deps } from './ports.js';
import { rawKey, submitReport } from './report.js';

const HOUR_MS = 3_600_000;
export const MAX_MESSAGES_PER_HOUR = 30;
const MAX_PICKUPS = 10;
const voiceKey = (draftId: string) => `voice/${draftId}.ogg`;

/** Deterministic, so a retried submit replays instead of conflicting. */
const statusToken = (pepper: string, draftId: string) => createHmac('sha256', pepper).update(`wa-status:${draftId}`).digest('base64url');

/** The donor this number is linked to, if exactly one. Looked up on every message: a link can be added later. */
async function linkedDonor(deps: Deps, senderHash: string) {
  const donors = (await deps.repo.findDonorsByPhoneHash(senderHash)).filter((v) => v.kind === 'donor');
  if (donors.length > 1) log.warn('whatsapp number on several donors', { count: donors.length });
  return donors.length === 1 ? donors[0] : undefined;
}

async function newSession(deps: Deps, senderHash: string, now: number, donor?: { volunteerId: string }): Promise<ChatSession> {
  return {
    senderHash,
    version: 0,
    role: donor ? 'donor' : 'citizen',
    ...(donor ? { donorId: donor.volunteerId } : {}),
    greeted: false,
    windowStart: now,
    msgCount: 0,
    seen: [],
    draftId: randomUUID(),
    photo: false,
    updatedAt: now,
  };
}

function resetDraft(s: ChatSession) {
  s.draftId = randomUUID();
  s.photo = false;
  delete s.lat;
  delete s.lng;
  delete s.pinName;
  delete s.childConcern;
  delete s.voice;
}

async function statusReply(deps: Deps, s: ChatSession, now: number): Promise<string> {
  const t = s.lastTicketId ? await deps.repo.getTicket(s.lastTicketId) : undefined;
  if (!t) return TEXT.noReport;
  if (s.role === 'donor') return `Your last listing: ${toReporterState(t.status)}.`;
  const v = reporterView(t.status, t.createdAt, now);
  return `${v.state}. ${v.message}`;
}

/** The photo must be an image the blur step can read; anything else is asked for again. */
async function savePhoto(deps: Deps, s: ChatSession, mediaId: string, replies: string[]): Promise<boolean> {
  const mime = await deps.messenger.saveMedia(mediaId, rawKey(s.draftId));
  if (mime !== 'image/jpeg') {
    await deps.images.delete(rawKey(s.draftId));
    replies.push('Please send it as a normal photo (JPEG).');
    return false;
  }
  return (s.photo = true);
}

async function citizenStep(deps: Deps, s: ChatSession, m: Inbound, replies: string[], now: number) {
  if (m.kind === 'text' && STATUS_WORDS.test(m.text)) return void replies.push(await statusReply(deps, s, now));
  if (m.kind === 'text' && CHILD_WORDS.test(m.text)) {
    s.childConcern = true;
    replies.push('Noted: a coordinator will handle this report, with the official helplines (Childline 1098, police 112).');
  }
  if (m.kind === 'audio') replies.push(deps.config.webUrl ? `${TEXT.voiceForDonors}\n${TEXT.registerDonor(deps.config.webUrl)}` : TEXT.voiceForDonors);
  if (m.kind === 'image' && !(await savePhoto(deps, s, m.mediaId, replies))) return;
  if (m.kind === 'location') Object.assign(s, { lat: m.lat, lng: m.lng });
  if (m.kind !== 'image' && m.kind !== 'location') {
    // Never leave a reporter in silence (found live: a live-location share got no reply). Say what is missing.
    if (m.kind === 'other') {
      log.info('whatsapp message not handled', { reasonCode: m.type || 'none' });
      replies.push(TEXT.unsupported);
    } else if (replies.length === 0) replies.push(s.photo ? TEXT.needLocation : s.lat !== undefined ? TEXT.needPhoto : TEXT.howTo);
    return;
  }

  if (!s.photo) return void replies.push(TEXT.needPhoto);
  if (s.lat === undefined || s.lng === undefined) return void replies.push(TEXT.needLocation);
  try {
    await submitReport(deps, {
      reportId: s.draftId,
      statusToken: statusToken(deps.config.pepper, s.draftId),
      lat: s.lat,
      lng: s.lng,
      capturedAt: now,
      childConcern: s.childConcern === true,
    });
  } catch (e) {
    if (e instanceof HttpError && e.status === 503) return void replies.push('Busy right now. Please send the location pin again.');
    throw e;
  }
  s.lastTicketId = (await deps.repo.getReport(s.draftId))?.ticketId ?? s.draftId;
  log.info('whatsapp report submitted', { reportId: s.draftId });
  resetDraft(s);
  replies.push(TEXT.received);
}

/** A donor's own pickup points, from their past listings (newest first, one per name). */
async function savedPickups(deps: Deps, donorId: string) {
  const seen = new Map<string, { name: string; lat: number; lng: number }>();
  for (const t of await deps.repo.listDonorListings(donorId, 50)) {
    const name = t.food?.pickupName;
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), { name, lat: t.lat, lng: t.lng });
  }
  return [...seen.values()].slice(0, MAX_PICKUPS);
}

async function readVoice(deps: Deps, s: ChatSession, m: { id: string; mediaId: string }, replies: string[]) {
  const key = voiceKey(s.draftId);
  await deps.messenger.saveMedia(m.mediaId, key);
  let transcript: unknown;
  try {
    transcript = await deps.transcriber.transcribe(key, `wa-${s.draftId}-${createHmac('sha256', 'job').update(m.id).digest('hex').slice(0, 8)}`);
  } finally {
    await deps.images.delete(key); // the recording is not needed once transcribed
  }
  const text = transcript === undefined ? '' : transcriptText(transcript);
  if (transcript === undefined) return void replies.push(deps.config.webUrl ? `${TEXT.voiceFailed}\n${TEXT.listOnWeb(deps.config.webUrl)}` : TEXT.voiceFailed);
  if (!text) return void replies.push(TEXT.voiceUnclear);
  const pickups = await savedPickups(deps, s.donorId!);
  const res = validateVoiceExtraction(await deps.listingModel.extract(text, pickups.map((p) => p.name)), pickups.length, deps.clock.now());
  if (!res.ok) return void replies.push(TEXT.voiceUnclear);
  const p = res.value.pickupIndex === undefined ? undefined : pickups[res.value.pickupIndex];
  s.voice = { ...res.value, ...(p ? { pickupName: p.name, pickupLat: p.lat, pickupLng: p.lng } : {}) };
  replies.push(heardText(res.value, p?.name));
}

async function donorStep(deps: Deps, s: ChatSession, m: Inbound, replies: string[], now: number) {
  if (m.kind === 'text' && STATUS_WORDS.test(m.text)) return void replies.push(await statusReply(deps, s, now));
  if (m.kind === 'audio') {
    delete s.voice; // a new note replaces the last one
    await readVoice(deps, s, m, replies);
    if (!s.voice) return; // the reply already says what went wrong
  }
  // A photo while a booking waits (and no new listing is being drafted) is that booking's tray photo.
  if (m.kind === 'image' && s.bookedId && !s.voice) return void replies.push(await readyFromChat(deps, s, m.mediaId));
  if (m.kind === 'image' && !(await savePhoto(deps, s, m.mediaId, replies))) return;
  if (m.kind === 'location') Object.assign(s, { lat: m.lat, lng: m.lng, pinName: m.pinName });
  if (m.kind === 'other') {
    log.info('whatsapp message not handled', { reasonCode: m.type || 'none' });
    return void replies.push(TEXT.unsupported);
  }
  // Plain text never posts a listing, but always gets the next step (never leave a donor in silence).
  if (!s.voice) return void replies.push(deps.config.webUrl ? `${TEXT.needVoice}\n${TEXT.listOnWeb(deps.config.webUrl)}` : TEXT.needVoice);
  const lat = s.lat ?? s.voice.pickupLat;
  const lng = s.lng ?? s.voice.pickupLng;
  // A booking that has come too close to its time is simply ready now (and needs the tray photo).
  const readyAt = s.voice.readyAt !== undefined && s.voice.readyAt - now >= MIN_BOOK_AHEAD_MS ? s.voice.readyAt : undefined;
  const missing: string[] = [];
  if (!s.photo && readyAt === undefined) missing.push(TEXT.needTrayPhoto);
  if (lat === undefined || lng === undefined) missing.push(TEXT.needPickupPin);
  if (missing.length) return void replies.push(missing.join(' '));
  if (m.kind === 'text') return; // everything is in: the listing was posted by the message that completed it

  const donor = await deps.repo.getVolunteer(s.donorId!);
  if (!donor || donor.kind !== 'donor' || !donor.approved) return void replies.push(TEXT.notApproved);
  let res: Awaited<ReturnType<typeof postListing>>;
  try {
    res = await postListing(deps, donor, s.draftId, {
      packaging: s.voice.packaging,
      portions: s.voice.portions,
      pickupName: s.lat !== undefined ? (s.pinName ?? 'WhatsApp location pin') : s.voice.pickupName,
      lat,
      lng,
      ...(readyAt !== undefined && { readyAt }),
    });
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 422) throw e;
    await deps.images.delete(rawKey(s.draftId));
    resetDraft(s);
    return void replies.push(TEXT.voiceUnclear);
  }
  s.lastTicketId = s.draftId;
  log.info('whatsapp listing posted', { ticketId: s.draftId, booked: readyAt !== undefined });
  if (readyAt !== undefined) {
    s.bookedId = s.draftId;
    if (s.photo) await deps.images.delete(rawKey(s.draftId)); // a booking's photo comes when it is ready
  }
  resetDraft(s);
  replies.push(readyAt !== undefined ? TEXT.booked(istClock(readyAt), 'mealPointHeld' in res && res.mealPointHeld === true) : TEXT.listed);
}

/** The tray photo for a waiting booking: save it under the booking and mark it ready. */
async function readyFromChat(deps: Deps, s: ChatSession, mediaId: string): Promise<string> {
  const id = s.bookedId!;
  if ((await deps.messenger.saveMedia(mediaId, rawKey(id))) !== 'image/jpeg') {
    await deps.images.delete(rawKey(id));
    return 'Please send it as a normal photo (JPEG).';
  }
  try {
    await markReady(deps, { userId: s.donorId!, groups: ['donor'] }, id); // the linked number is the donor's sign-in here
  } catch (e) {
    if (!(e instanceof HttpError) || e.status >= 500) throw e;
    delete s.bookedId;
    return TEXT.bookingClosed;
  }
  delete s.bookedId;
  log.info('whatsapp booking ready', { ticketId: id });
  return TEXT.readySent;
}

/** One inbound message. Idempotent per message id; conditional writes settle races between messages. */
export async function handleWhatsApp(deps: Deps, m: Inbound): Promise<void> {
  const now = deps.clock.now();
  const senderHash = phoneHash(deps.config.pepper, m.from);
  for (let attempt = 0; attempt < 4; attempt++) {
    const prev = await deps.repo.getChat(senderHash);
    if (prev?.seen.includes(m.id)) return;
    const donor = await linkedDonor(deps, senderHash);
    let s = prev ? structuredClone(prev) : await newSession(deps, senderHash, now, donor);
    if (prev && prev.donorId !== donor?.volunteerId) {
      // Linked (or relinked) since the chat began: start over in the right role, keep the rate limit and dedupe.
      s = { ...(await newSession(deps, senderHash, now, donor)), version: prev.version, seen: prev.seen, windowStart: prev.windowStart, msgCount: prev.msgCount, ...(prev.lastTicketId && { lastTicketId: prev.lastTicketId }) };
    }
    s.seen = [...s.seen, m.id].slice(-20);
    if (now - s.windowStart >= HOUR_MS) Object.assign(s, { windowStart: now, msgCount: 0 });
    s.msgCount += 1;
    const replies: string[] = [];
    if (s.msgCount > MAX_MESSAGES_PER_HOUR) {
      if (s.msgCount === MAX_MESSAGES_PER_HOUR + 1) replies.push(TEXT.slowDown);
    } else {
      if (!s.greeted) {
        replies.push(s.role === 'donor' ? TEXT.donorGreeting : TEXT.greeting);
        s.greeted = true;
      }
      await (s.role === 'donor' ? donorStep : citizenStep)(deps, s, m, replies, now);
    }
    s.updatedAt = now;
    if (!(await deps.repo.putChat(s, prev?.version))) continue; // another message won the race: redo on its state
    for (const r of replies) await deps.messenger.send(m.from, r);
    return;
  }
  log.warn('whatsapp chat busy', { messageId: m.id });
}
