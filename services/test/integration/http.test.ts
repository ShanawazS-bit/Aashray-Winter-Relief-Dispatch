/**
 * HTTP integration: boots the real dev server on a free port and drives the whole loop over
 * HTTP, exactly as the PWA does (JSON API, multipart uploads to the presigned-POST stand-in,
 * image fetches). Same router and use cases as the Lambdas; in-memory adapters behind them.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Jimp } from 'jimp';
import ngeohash from 'ngeohash';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDevServer, type DevServer } from '../../src/local/server.js';

const RANCHI = { lat: 23.3441, lng: 85.3096 };
const NEAR = ngeohash.encode(RANCHI.lat, RANCHI.lng, 5);
const BBOX = '23.130,84.940,23.610,85.450';

let dev: DevServer;
let JPEG: Uint8Array;

/** Server clock offset that makes "now" the given IST hour today. */
function istOffset(hour: number) {
  const now = new Date();
  const istMidnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 5.5 * 3600_000;
  return istMidnightUtc + hour * 3600_000 - Date.now();
}

type Who = { user: string; role: 'volunteer' | 'coordinator' | 'caretaker'; shelter?: string };
const asHeaders = (w?: Who): Record<string, string> =>
  w ? { 'x-dev-user': w.user, 'x-dev-role': w.role, ...(w.shelter && { 'x-dev-shelter': w.shelter }) } : {};

async function http(method: string, path: string, opts: { body?: unknown; who?: Who; headers?: Record<string, string>; raw?: string } = {}) {
  const res = await fetch(`${dev.base}${path}`, {
    method,
    headers: { ...(opts.body !== undefined || opts.raw ? { 'content-type': 'application/json' } : {}), ...asHeaders(opts.who), ...opts.headers },
    body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown> & unknown[]) : undefined };
}

async function postForm(upload: { url: string; fields: Record<string, string> }, bytes: Uint8Array) {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', new Blob([Buffer.from(bytes)], { type: 'image/jpeg' }), 'photo.jpg');
  return fetch(upload.url, { method: 'POST', body: form });
}

const asha: Who = { user: 'vol-fake-asha', role: 'volunteer' };
const ravi: Who = { user: 'vol-fake-ravi', role: 'volunteer' };
const coord: Who = { user: 'coord-1', role: 'coordinator' };

let offset = 0;
function setClock(hour: number) {
  offset = istOffset(hour);
  dev.setClockOffset(offset);
}

async function report(capturedAt = Date.now() + offset) {
  const reportId = randomUUID();
  const statusToken = randomBytes(32).toString('base64url');
  const up = await http('POST', '/reports/upload', { body: { reportId } });
  expect(up.status).toBe(200);
  const uploaded = await postForm((up.body as unknown as { upload: { url: string; fields: Record<string, string> } }).upload, JPEG);
  expect(uploaded.status).toBe(204);
  const sub = await http('POST', '/reports', { body: { reportId, statusToken, ...RANCHI, capturedAt, childConcern: false } });
  expect(sub.status).toBe(200);
  await dev.deps.workflow.lastRun;
  const status = async () => (await http('GET', `/reports/${reportId}/status`, { headers: { 'x-status-token': statusToken } })).body as unknown as { state: string };
  return { reportId, statusToken, status };
}

beforeAll(async () => {
  JPEG = new Uint8Array(await new Jimp({ width: 320, height: 240, color: 0x336699ff }).getBuffer('image/jpeg'));
  dev = await startDevServer({ port: 0, sweep: false });
});
afterAll(async () => dev.close());
beforeEach(async () => {
  // Fresh state per test: restart the server (new in-memory deps, seed data reloaded).
  await dev.close();
  dev = await startDevServer({ port: 0, sweep: false });
  setClock(14);
});

describe('HTTP: public API', () => {
  it('serves config with 112 and the server clock, never cached', async () => {
    const r = await http('GET', '/config');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ emergencyNumber: '112' });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('answers CORS preflight', async () => {
    const r = await fetch(`${dev.base}/reports`, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(r.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('rejects invalid JSON, oversized JSON bodies and unknown routes', async () => {
    expect((await http('POST', '/reports', { raw: '{nope' })).status).toBe(400);
    expect((await http('POST', '/reports', { raw: JSON.stringify({ pad: 'x'.repeat(17 * 1024) }) })).status).toBe(413);
    expect((await http('GET', '/nope')).status).toBe(404);
  });

  it('upload stand-in accepts only expected keys and sizes', async () => {
    const reportId = randomUUID();
    const up = (await http('POST', '/reports/upload', { body: { reportId } })).body as unknown as { upload: { url: string; fields: Record<string, string> } };
    expect(up.upload.fields.key).toBe(`raw/${reportId}.jpg`);
    expect((await postForm({ ...up.upload, fields: { key: 'blurred/x.jpg' } }, JPEG)).status).toBe(400);
    expect((await postForm({ ...up.upload, fields: { key: '../../etc/passwd' } }, JPEG)).status).toBe(400);
    const tooBig = new Uint8Array(dev.deps.config.maxUploadBytes + 1);
    expect((await postForm(up.upload, tooBig)).status).toBe(413);
    expect(dev.deps.images.objects.has(`raw/${reportId}.jpg`)).toBe(false);
  });

  it('status needs the right token, and a wrong token looks like an unknown report', async () => {
    const r = await report();
    expect(await r.status()).toMatchObject({ state: 'Received' });
    const wrong = await http('GET', `/reports/${r.reportId}/status`, { headers: { 'x-status-token': 'x'.repeat(43) } });
    const unknown = await http('GET', `/reports/${randomUUID()}/status`, { headers: { 'x-status-token': r.statusToken } });
    expect(wrong.status).toBe(404);
    expect(unknown).toMatchObject({ status: wrong.status, body: wrong.body });
  });
});

describe('HTTP: full loop, day', () => {
  it('report → blur → match → accept → caretaker code → drop-off photo → close; reporter sees three states', async () => {
    const r = await report();
    expect(await r.status()).toMatchObject({ state: 'Received' });

    // Coordinator sees the blurred image only; the raw image is never served.
    const detail = (await http('GET', `/coordinator/tickets/${r.reportId}`, { who: coord })).body as unknown as { blurredImageUrl: string; supplyHold: { itemId: string } };
    expect(detail.blurredImageUrl).toContain('blurred');
    expect((await fetch(detail.blurredImageUrl)).headers.get('content-type')).toBe('image/jpeg');
    expect((await fetch(`${dev.base}/dev-image/${encodeURIComponent(`raw/${r.reportId}.jpg`)}`)).status).toBe(404);
    expect(dev.deps.images.objects.has(`raw/${r.reportId}.jpg`)).toBe(false);

    // Volunteer inbox by coarse cell, then accept with a POST.
    const inbox = (await http('GET', `/volunteer/tickets?near=${NEAR}`, { who: asha })).body as unknown as { ticketId: string }[];
    expect(inbox.map((t) => t.ticketId)).toContain(r.reportId);
    expect((await http('POST', `/volunteer/tickets/${r.reportId}/accept`, { who: asha })).status).toBe(200);
    expect(await r.status()).toMatchObject({ state: 'Assigned' });

    const caretaker: Who = { user: 'care-1', role: 'caretaker', shelter: detail.supplyHold.itemId };
    const { code } = (await http('POST', `/caretaker/tickets/${r.reportId}/code`, { who: caretaker })).body as unknown as { code: string };
    expect(code).toMatch(/^\d{6}$/);

    const drop = (await http('POST', `/volunteer/tickets/${r.reportId}/dropoff-upload`, { who: asha })).body as unknown as {
      key: string;
      upload: { url: string; fields: Record<string, string> };
    };
    expect((await postForm(drop.upload, JPEG)).status).toBe(204);
    const closed = await http('POST', `/volunteer/tickets/${r.reportId}/close`, { who: asha, body: { outcome: 'helped', code, photoKey: drop.key } });
    expect(closed).toMatchObject({ status: 200, body: { status: 'helped' } });
    expect(await r.status()).toMatchObject({ state: 'Resolved' });

    // Every image is gone after close, and the reporter view carries nothing else.
    expect([...dev.deps.images.objects.keys()].filter((k) => k.includes(r.reportId))).toEqual([]);
    expect((await fetch(detail.blurredImageUrl)).status).toBe(404);
    expect(Object.keys(await r.status()).sort()).toEqual(['emergencyNumber', 'message', 'state']);
  });

  it('GET never changes state: a link preview fetching the accept URL does nothing', async () => {
    const r = await report();
    expect((await http('GET', `/volunteer/tickets/${r.reportId}/accept`, { who: asha })).status).toBe(404);
    expect(await r.status()).toMatchObject({ state: 'Received' });
  });
});

describe('HTTP: night rule over the wire', () => {
  it('at 11 PM IST one accept waits for a second volunteer, then a team of two is assigned', async () => {
    setClock(23);
    const r = await report();
    expect((await http('POST', `/volunteer/tickets/${r.reportId}/accept`, { who: asha })).body).toMatchObject({ status: 'pending_second_accept' });
    expect(await r.status()).toMatchObject({ state: 'Received' });
    expect((await http('POST', `/volunteer/tickets/${r.reportId}/accept`, { who: asha })).status).toBe(409);
    expect((await http('POST', `/volunteer/tickets/${r.reportId}/accept`, { who: ravi })).body).toMatchObject({ status: 'assigned' });
    expect(await r.status()).toMatchObject({ state: 'Assigned' });
  });
});

describe('HTTP: access control', () => {
  it('no identity means 401 on staff routes; wrong role means 403', async () => {
    expect((await http('GET', `/volunteer/tickets?near=${NEAR}`)).status).toBe(401);
    expect((await http('GET', '/coordinator/queue', { who: asha })).status).toBe(403);
    expect((await http('GET', '/coordinator/queue', { who: { user: 'x', role: 'admin' as never } })).status).toBe(401);
  });

  it('an unapproved volunteer sees nothing until a coordinator approves them', async () => {
    await report();
    const newbie: Who = { user: 'brand-new', role: 'volunteer' };
    await http('POST', '/volunteer/register', { who: newbie });
    expect((await http('GET', `/volunteer/tickets?near=${NEAR}`, { who: newbie })).status).toBe(403);
    await http('POST', '/coordinator/volunteers/brand-new/approve', { who: coord, body: {} });
    expect(((await http('GET', `/volunteer/tickets?near=${NEAR}`, { who: newbie })).body as unknown[]).length).toBe(1);
  });

  it('the live map is viewport-bounded and never leaks secrets', async () => {
    await report();
    const map = await http('GET', `/coordinator/tickets?bbox=${BBOX}`, { who: coord });
    expect((map.body as unknown[]).length).toBe(1);
    expect(JSON.stringify(map.body)).not.toMatch(/taskToken|rawImageKey|"handoff"/);
    expect((await http('GET', '/coordinator/tickets', { who: coord })).body).toEqual({ error: 'BBOX_REQUIRED' });
  });
});

describe('HTTP: dev clock', () => {
  it('shifts the server clock for demos', async () => {
    const before = Date.now();
    const r = await http('POST', '/dev/clock', { body: { offsetMs: 3600_000 } });
    expect((r.body as unknown as { now: number }).now).toBeGreaterThanOrEqual(before + 3600_000 - 1000);
  });
});
