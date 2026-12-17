/**
 * Live system + acceptance tests against the deployed stack. Skipped unless LIVE=1.
 *   LIVE=1 AWS_PROFILE=raahatsetu AWS_REGION=ap-southeast-2 npx vitest run services/test/live
 * Reads infra/cdk-outputs.json. Creates [FAKE] Cognito users with random passwords (never printed)
 * and deletes them afterwards. Sends no SMS or WhatsApp: alert topics have no subscribers.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signIn, signOut } from 'aws-amplify/auth';
import { Jimp } from 'jimp';
import ngeohash from 'ngeohash';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OUT = new URL('../../../infra/cdk-outputs.json', import.meta.url);
const live = process.env.LIVE === '1' && existsSync(OUT);
const o = live ? (JSON.parse(readFileSync(OUT, 'utf8')) as Record<string, Record<string, string>>).WinterReliefDispatch! : {};
const API = (o.ApiUrl ?? '').replace(/\/$/, '');
// Near the [FAKE] seeded shelters (further out, matching finds no supply). Runs close what they open,
// so dedupe never merges a report into an earlier run's ticket.
const RANCHI = { lat: 23.3441 + Math.random() * 0.01, lng: 85.3096 + Math.random() * 0.01 };
const NEAR = ngeohash.encode(RANCHI.lat, RANCHI.lng, 5);
const RUN = randomBytes(3).toString('hex');

const idp = new CognitoIdentityProviderClient({});
const created: string[] = [];
const passwords = new Map<string, string>();
const subs = new Map<string, string>();
/** Tickets this run opened; closed in afterAll. LIVE_CLOSE=id,id closes leftovers from an aborted run. */
const opened = new Set<string>((process.env.LIVE_CLOSE ?? '').split(',').filter(Boolean));
let JPEG: Uint8Array;

async function makeUser(role: 'volunteer' | 'coordinator' | 'caretaker', attrs: Record<string, string> = {}) {
  const username = `fake-${role}-${RUN}-${created.length}@example.com`;
  const password = `Aa1!${randomBytes(18).toString('base64url')}`;
  await idp.send(
    new AdminCreateUserCommand({
      UserPoolId: o.UserPoolId,
      Username: username,
      MessageAction: 'SUPPRESS',
      UserAttributes: [{ Name: 'email', Value: username }, { Name: 'email_verified', Value: 'true' }, { Name: 'given_name', Value: `[FAKE] ${role}` }, ...Object.entries(attrs).map(([Name, Value]) => ({ Name, Value }))],
    }),
  );
  created.push(username);
  await idp.send(new AdminSetUserPasswordCommand({ UserPoolId: o.UserPoolId, Username: username, Password: password, Permanent: true }));
  await idp.send(new AdminAddUserToGroupCommand({ UserPoolId: o.UserPoolId, Username: username, GroupName: role }));
  passwords.set(username, password);
  return username;
}

/** Fresh ID token (groups and custom attributes are read from it). */
async function token(username: string) {
  await signOut().catch(() => {});
  const r = await signIn({ username, password: passwords.get(username)! });
  expect(r.isSignedIn).toBe(true);
  const id = (await fetchAuthSession()).tokens!.idToken!;
  subs.set(username, String(id.payload.sub));
  return id.toString();
}

async function http(method: string, path: string, opts: { body?: unknown; auth?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.auth ? { authorization: opts.auth } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* plain text */
  }
  return { status: res.status, headers: res.headers, body: body as Record<string, unknown> & unknown[] };
}

async function postForm(upload: { url: string; fields: Record<string, string> }, bytes: Uint8Array) {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', new Blob([Buffer.from(bytes)], { type: 'image/jpeg' }), 'photo.jpg');
  return fetch(upload.url, { method: 'POST', body: form });
}

async function until<T>(what: string, f: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function report(at = RANCHI, extra: Record<string, unknown> = {}) {
  const reportId = randomUUID();
  const statusToken = randomBytes(32).toString('base64url');
  const up = await http('POST', '/reports/upload', { body: { reportId } });
  expect(up.status).toBe(200);
  expect((await postForm((up.body as unknown as { upload: { url: string; fields: Record<string, string> } }).upload, JPEG)).status).toBe(204);
  const sub = await http('POST', '/reports', { body: { reportId, statusToken, ...at, capturedAt: Date.now(), childConcern: false, ...extra } });
  expect(sub.status, JSON.stringify(sub.body)).toBe(200);
  const ticketId = (sub.body as unknown as { ticketId?: string }).ticketId ?? reportId;
  opened.add(ticketId);
  const status = async () => (await http('GET', `/reports/${reportId}/status`, { headers: { 'x-status-token': statusToken } })).body as unknown as Record<string, unknown>;
  return { reportId, ticketId, statusToken, status };
}

describe.skipIf(!live)('live system', () => {
  let coord: string, vol1: string, vol2: string;
  let coordTok: string;
  let r: Awaited<ReturnType<typeof report>>;

  beforeAll(async () => {
    Amplify.configure({ Auth: { Cognito: { userPoolId: o.UserPoolId!, userPoolClientId: o.UserPoolClientId! } } });
    JPEG = new Uint8Array(await new Jimp({ width: 640, height: 480, color: 0x445566ff }).getBuffer('image/jpeg'));
    coord = await makeUser('coordinator');
    vol1 = await makeUser('volunteer');
    vol2 = await makeUser('volunteer');
    for (const u of [vol1, vol2]) await token(u);
    coordTok = await token(coord);
  }, 120_000);

  afterAll(async () => {
    const c = await token(coord).catch(() => undefined);
    for (const id of opened) if (c) await http('POST', `/coordinator/tickets/${id}/close`, { auth: c, body: { reason: 'FALSE_REPORT' } }).catch(() => {}); // 409 if already closed
    await signOut().catch(() => {});
    for (const u of created) await idp.send(new AdminDeleteUserCommand({ UserPoolId: o.UserPoolId, Username: u })).catch(() => {});
  });

  it('ST-01 public config leads with 112 and is never cached', async () => {
    const c = await http('GET', '/config');
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ emergencyNumber: '112' });
    expect(c.headers.get('cache-control')).toBe('no-store');
  });

  it('ST-02 staff routes need a login, and the wrong role is refused', async () => {
    expect((await http('GET', `/volunteer/tickets?near=${NEAR}`)).status).toBe(401);
    expect((await http('GET', '/coordinator/queue')).status).toBe(401);
    const v = await token(vol1);
    expect((await http('GET', '/coordinator/queue', { auth: v })).status).toBe(403);
  }, 60_000);

  it('ST-03 an unapproved volunteer sees no tickets until a coordinator approves', async () => {
    for (const u of [vol1, vol2]) {
      const t = await token(u);
      const reg = await http('POST', '/volunteer/register', { auth: t, body: {} });
      expect(reg.status, JSON.stringify(reg.body)).toBeLessThan(300);
      expect((await http('GET', `/volunteer/tickets?near=${NEAR}`, { auth: t })).status).toBe(403);
      const ap = await http('POST', `/coordinator/volunteers/${subs.get(u)}/approve`, { auth: coordTok, body: {} });
      expect(ap.status, JSON.stringify(ap.body)).toBe(200);
      expect((await http('GET', `/volunteer/tickets?near=${NEAR}`, { auth: await token(u) })).status).toBe(200);
    }
  }, 120_000);

  it('ST-04 report: upload, submit, workflow blurs and matches; reporter sees only Received', async () => {
    r = await report();
    expect(await r.status()).toMatchObject({ state: 'Received', emergencyNumber: '112' });
    const detail = await until('coordinator ticket', async () => {
      const d = await http('GET', `/coordinator/tickets/${r.ticketId}`, { auth: coordTok });
      return d.status === 200 && (d.body as { blurredImageUrl?: string }).blurredImageUrl ? d.body : undefined;
    });
    expect((detail as unknown as { status: string }).status).toMatch(/^(matched|escalated)$/); // escalated: no person found in the test photo
    const json = JSON.stringify(detail);
    expect(json).not.toMatch(/rawImageKey|taskToken|"handoff"|codeHash/);
    const img = await fetch((detail as unknown as { blurredImageUrl: string }).blurredImageUrl);
    expect(img.status).toBe(200);
    expect(Object.keys(await r.status()).sort()).toEqual(['emergencyNumber', 'message', 'state']);
  }, 180_000);
  it('ST-05 volunteer accepts (night: needs two), caretaker code + drop-off photo close it; reporter sees Resolved', async () => {
    // The test photo has no person in it, so the workflow sends it to a coordinator; triage by hand, then requeue.
    const c = await token(coord);
    const before = (await http('GET', `/coordinator/tickets/${r.ticketId}`, { auth: c })).body as unknown as { status: string };
    if (before.status === 'escalated') {
      const rq = await http('POST', `/coordinator/tickets/${r.ticketId}/requeue`, { auth: c, body: { headcount: 1, urgency: 2 } });
      expect(rq.status, JSON.stringify(rq.body)).toBe(200);
    }
    const t1 = await token(vol1);
    await until('ticket in volunteer inbox', async () => {
      const inbox = (await http('GET', `/volunteer/tickets?near=${NEAR}`, { auth: t1 })).body as unknown as { ticketId: string }[];
      return Array.isArray(inbox) && inbox.some((x) => x.ticketId === r.ticketId) ? true : undefined;
    });
    expect(JSON.stringify((await http('GET', `/volunteer/tickets?near=${NEAR}`, { auth: t1 })).body)).not.toMatch(/"lat"|"lng"|rawImageKey|taskToken/);
    const a1 = await http('POST', `/volunteer/tickets/${r.ticketId}/accept`, { auth: t1 });
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    if ((a1.body as { status?: string }).status === 'pending_second_accept') {
      expect(await r.status()).toMatchObject({ state: 'Received' }); // night rule: no solo dispatch
      const a2 = await http('POST', `/volunteer/tickets/${r.ticketId}/accept`, { auth: await token(vol2) });
      expect(a2.body).toMatchObject({ status: 'assigned' });
    } else expect(a1.body).toMatchObject({ status: 'assigned' });
    expect(await r.status()).toMatchObject({ state: 'Assigned' });

    const detail = (await http('GET', `/coordinator/tickets/${r.ticketId}`, { auth: await token(coord) })).body as unknown as { supplyHold?: { itemId: string } };
    expect(detail.supplyHold?.itemId, JSON.stringify(detail)).toBeTruthy();
    const care = await makeUser('caretaker', { 'custom:shelterId': detail.supplyHold!.itemId });
    const code = await http('POST', `/caretaker/tickets/${r.ticketId}/code`, { auth: await token(care) });
    expect(code.status, JSON.stringify(code.body)).toBe(200);
    const digits = (code.body as unknown as { code: string }).code;
    expect(digits).toMatch(/^\d{4,6}$/);

    const vt = await token(vol1);
    const drop = (await http('POST', `/volunteer/tickets/${r.ticketId}/dropoff-upload`, { auth: vt })).body as unknown as { key: string; upload: { url: string; fields: Record<string, string> } };
    expect((await postForm(drop.upload, JPEG)).status).toBe(204);
    const wrong = await http('POST', `/volunteer/tickets/${r.ticketId}/close`, { auth: vt, body: { outcome: 'helped', code: digits === '0000' ? '1111' : '0000'.padEnd(digits.length, '0'), photoKey: drop.key } });
    expect(wrong.status).not.toBe(200);
    const closed = await http('POST', `/volunteer/tickets/${r.ticketId}/close`, { auth: vt, body: { outcome: 'helped', code: digits, photoKey: drop.key } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body).toMatchObject({ status: 'helped' });
    expect(await r.status()).toMatchObject({ state: 'Resolved' });
    expect(Object.keys(await r.status()).sort()).toEqual(['emergencyNumber', 'message', 'state']);
  }, 300_000);

  it('ST-06 GET never changes state; the map needs a viewport and leaks no secrets', async () => {
    const t = await token(vol1);
    expect((await http('GET', `/volunteer/tickets/${randomUUID()}/accept`, { auth: t })).status).not.toBe(200);
    const c = await token(coord);
    expect((await http('GET', '/coordinator/tickets', { auth: c })).body).toEqual({ error: 'BBOX_REQUIRED' });
    const map = await http('GET', `/coordinator/tickets?bbox=23.130,84.940,23.610,85.450`, { auth: c });
    expect(map.status).toBe(200);
    expect(JSON.stringify(map.body)).not.toMatch(/taskToken|rawImageKey|"handoff"/);
  }, 60_000);

  it('AT-08 a child concern goes to a coordinator with helplines, never to volunteers, and cannot be requeued', async () => {
    const spot = { lat: RANCHI.lat + 0.01, lng: RANCHI.lng + 0.01 };
    const reportId = randomUUID();
    const statusToken = randomBytes(32).toString('base64url');
    const up = (await http('POST', '/reports/upload', { body: { reportId } })).body as unknown as { upload: { url: string; fields: Record<string, string> } };
    expect((await postForm(up.upload, JPEG)).status).toBe(204);
    const sub = await http('POST', '/reports', { body: { reportId, statusToken, ...spot, capturedAt: Date.now(), childConcern: true } });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const id = (sub.body as unknown as { ticketId?: string }).ticketId ?? reportId;
    opened.add(id);
    const c = await token(coord);
    const d = await until('safeguarding ticket', async () => {
      const x = (await http('GET', `/coordinator/tickets/${id}`, { auth: c })).body as unknown as { safeguarding?: boolean; helplines?: unknown; status: string };
      return x.safeguarding && x.status === 'escalated' ? x : undefined;
    });
    expect(d.helplines).toBeTruthy();
    const q = (await http('GET', '/coordinator/queue?queue=P0', { auth: c })).body as unknown as { ticketId: string }[];
    expect(q.map((t) => t.ticketId)).toContain(id); // D4: was P2 when the photo showed no person
    const near = ngeohash.encode(spot.lat, spot.lng, 5);
    const inbox = (await http('GET', `/volunteer/tickets?near=${near}`, { auth: await token(vol1) })).body as unknown as { ticketId: string }[];
    expect(inbox.map((t) => t.ticketId)).not.toContain(id);
    expect((await http('POST', `/coordinator/tickets/${id}/requeue`, { auth: await token(coord), body: { headcount: 1, urgency: 1 } })).body).toEqual({ error: 'SAFEGUARDING_NOT_DISPATCHABLE' });
    expect((await http('POST', `/coordinator/tickets/${id}/close`, { auth: await token(coord), body: { reason: 'HANDED_TO_AUTHORITIES' } })).status).toBe(200);
  }, 180_000);

  it('AT-09 "declined help" is a valid final state, and the reporter sees only Resolved', async () => {
    const x = await report({ lat: RANCHI.lat - 0.01, lng: RANCHI.lng - 0.01 });
    const c = await token(coord);
    await until('ticket processed', async () => {
      const t = (await http('GET', `/coordinator/tickets/${x.ticketId}`, { auth: c })).body as unknown as { status?: string };
      return t.status && t.status !== 'received' ? t : undefined;
    });
    const closed = await http('POST', `/coordinator/tickets/${x.ticketId}/close`, { auth: c, body: { reason: 'DECLINED' } });
    expect(closed.body).toEqual({ status: 'declined' });
    const st = await x.status();
    expect(Object.keys(st).sort()).toEqual(['emergencyNumber', 'message', 'state']);
    expect(['Resolved', 'Received']).toContain(st.state);
    expect(JSON.stringify(st)).not.toMatch(/declin/i); // no outcome detail for reporters
  }, 180_000);

  it('AT-10 Jharkhand: a Jamshedpur report is matched to [FAKE] Jamshedpur supply', async () => {
    const x = await report({ lat: 22.80 + Math.random() * 0.005, lng: 86.20 + Math.random() * 0.005 });
    const c = await token(coord);
    const first = await until('ticket processed', async () => {
      const t = (await http('GET', `/coordinator/tickets/${x.ticketId}`, { auth: c })).body as unknown as { status?: string };
      return t.status && t.status !== 'received' ? t : undefined;
    });
    if (first.status === 'escalated') expect((await http('POST', `/coordinator/tickets/${x.ticketId}/requeue`, { auth: c, body: { headcount: 1, urgency: 2 } })).status).toBe(200);
    const held = await until('supply hold', async () => {
      const t = (await http('GET', `/coordinator/tickets/${x.ticketId}`, { auth: c })).body as unknown as { supplyHold?: { itemId: string }; status: string };
      return t.supplyHold ? t : undefined;
    });
    expect(held.supplyHold!.itemId).toMatch(/-jsr$/);
  }, 180_000);

  it('AT-11 v3 taps: a photo with nobody in shot is still dispatched, with urgency from the rules (no model)', async () => {
    const x = await report({ lat: 23.7957 + Math.random() * 0.004, lng: 86.4304 + Math.random() * 0.004 }, { taps: { peopleCount: 2, noCover: true, wetClothes: true, landmark: 'near the station gate' } });
    const c = await token(coord);
    const t = await until('tap-triaged ticket', async () => {
      const v = (await http('GET', `/coordinator/tickets/${x.ticketId}`, { auth: c })).body as unknown as { status?: string; urgency?: number; triage?: { headcount: number; landmarks: string[] }; escalationReason?: string };
      return v.status && !['received', 'triaged'].includes(v.status) ? v : undefined;
    });
    expect(t.escalationReason).toBeUndefined();
    expect(t).toMatchObject({ urgency: 3, triage: { headcount: 2, landmarks: ['near the station gate'] } });
  }, 180_000);

  it('AT-12 invalid taps are refused before anything is created', async () => {
    const res = await http('POST', '/reports', { body: { reportId: randomUUID(), statusToken: randomBytes(32).toString('base64url'), ...RANCHI, taps: { peopleCount: 99 } } });
    expect(res).toMatchObject({ status: 400, body: { error: 'INVALID_TAPS' } });
  });

  it('ST-07 bad input is refused at the edge', async () => {
    const bad = await fetch(`${API}/reports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    expect(bad.status).toBe(400);
    const wrongTok = await http('GET', `/reports/${r.reportId}/status`, { headers: { 'x-status-token': 'x'.repeat(43) } });
    expect(wrongTok.status).toBe(404);
    const up = await http('POST', '/reports/upload', { body: { reportId: 'not-a-uuid' } });
    expect(up.status).toBe(400);
  });
});

describe.skipIf(!live)('live WhatsApp webhook', () => {
  it('ST-20 rejects a wrong verify token and unsigned or forged messages', async () => {
    const q = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '123' });
    expect((await fetch(`${o.WhatsAppWebhookUrl}?${q}`)).status).not.toBe(200);
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    expect((await fetch(o.WhatsAppWebhookUrl!, { method: 'POST', body, headers: { 'content-type': 'application/json' } })).status).not.toBe(200);
    const forged = 'sha256=' + createHmac('sha256', 'forged').update(body).digest('hex');
    expect((await fetch(o.WhatsAppWebhookUrl!, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': forged } })).status).not.toBe(200);
  });

  it('ST-21 answers the subscription check with the right verify token', async () => {
    const s = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: o.WhatsAppSecretName }));
    const { verifyToken } = JSON.parse(s.SecretString!) as { verifyToken: string };
    const q = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '987654' });
    const res = await fetch(`${o.WhatsAppWebhookUrl}?${q}`);
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 200, body: '987654' });
  });
});
