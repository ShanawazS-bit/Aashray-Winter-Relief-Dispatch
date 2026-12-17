/**
 * LOCAL DEV SERVER. Not deployed anywhere.
 * Runs the exact same router and use cases as the Lambdas, with in-memory adapters:
 * - Detector: DevDetector (pixelates the central 90% of every photo; no Rekognition offline)
 * - Triage: canned output labelled "DEV MODE: fake triage" (no Bedrock offline)
 * - Workflow: LocalWorkflow mirrors the Step Functions state machine
 * - Auth: x-dev-user / x-dev-role headers. This exists ONLY here; Lambdas read Cognito claims.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { DevDetector } from '../adapters/memory/local.js';
import { makeMemoryDeps, type MemoryDeps } from '../adapters/memory/deps.js';
import type { Group, Principal } from '../core/auth.js';
import { sweepExpiredHolds } from '../core/pipeline.js';
import { route } from '../core/router.js';

const HOST = '127.0.0.1';

const GROUPS: Group[] = ['volunteer', 'coordinator', 'caretaker', 'donor'];

function devPrincipal(req: IncomingMessage): Principal | undefined {
  const user = req.headers['x-dev-user'];
  const role = req.headers['x-dev-role'];
  if (typeof user !== 'string' || typeof role !== 'string' || !GROUPS.includes(role as Group)) return undefined;
  const shelter = req.headers['x-dev-shelter'];
  return { userId: user, groups: [role as Group], displayName: user, shelterId: typeof shelter === 'string' ? shelter : undefined };
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('TOO_LARGE');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, status: number, body: unknown, origin?: string) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'access-control-allow-origin': origin ?? '*',
    'access-control-allow-headers': 'content-type,authorization,x-status-token,x-dev-user,x-dev-role,x-dev-shelter',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

export interface DevServer {
  server: Server;
  deps: MemoryDeps;
  base: string;
  setClockOffset(ms: number): void;
  close(): Promise<void>;
}

/**
 * Starts the dev API. Port 0 picks a free port (used by the HTTP integration tests).
 * The hold sweeper runs every 60 s unless `sweep` is false.
 */
export async function startDevServer(opts: { port?: number; acceptWaitMs?: number; sweep?: boolean; seed?: boolean } = {}): Promise<DevServer> {
  let BASE = '';
  // Built once the port is known (the image URLs need it); requests only arrive after that.
  const ref: { deps?: MemoryDeps } = {};
  let clockOffset = 0;
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const deps = ref.deps!;
    try {
      const url = new URL(req.url ?? '/', BASE);
      if (req.method === 'OPTIONS') return send(res, 204, undefined, origin);

      // Stand-in for the S3 presigned POST: multipart form with fields then the file.
      if (req.method === 'POST' && url.pathname === '/dev-upload') {
        const buf = await readBody(req, deps.config.maxUploadBytes + 64 * 1024);
        const form = await new Request(BASE, { method: 'POST', headers: { 'content-type': req.headers['content-type'] ?? '' }, body: new Uint8Array(buf) }).formData();
        const key = form.get('key');
        const file = form.get('file');
        if (typeof key !== 'string' || !(file instanceof Blob)) return send(res, 400, { error: 'BAD_UPLOAD' }, origin);
        if (!/^(raw\/[0-9a-f-]{36}\.jpg|dropoff\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg)$/.test(key)) return send(res, 400, { error: 'BAD_KEY' }, origin);
        if (file.size > deps.config.maxUploadBytes) return send(res, 413, { error: 'TOO_LARGE' }, origin);
        await deps.images.put(key, new Uint8Array(await file.arrayBuffer()), 'image/jpeg');
        return send(res, 204, undefined, origin);
      }

      // Stand-in for presigned GET. Only blurred images are ever served; raw never.
      if (req.method === 'GET' && url.pathname.startsWith('/dev-image/')) {
        const key = decodeURIComponent(url.pathname.slice('/dev-image/'.length));
        if (!key.startsWith('blurred/') || !(await deps.images.exists(key))) return send(res, 404, { error: 'NOT_FOUND' }, origin);
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'access-control-allow-origin': origin ?? '*' });
        return res.end(Buffer.from(await deps.images.get(key)));
      }

      // Dev-only helpers for the demo.
      if (url.pathname === '/dev/state' && req.method === 'GET') {
        return send(res, 200, { supply: [...deps.repo.supply.values()], volunteers: await deps.repo.listVolunteers(), notifications: deps.notifier.sent.slice(-20) }, origin);
      }
      if (url.pathname === '/dev/clock' && req.method === 'POST') {
        // Shift the server clock (for example, to demo the night rule at 11 PM IST).
        const body = JSON.parse((await readBody(req, 1024)).toString() || '{}') as { offsetMs?: number };
        clockOffset = Number(body.offsetMs ?? 0);
        return send(res, 200, { now: deps.clock.now() }, origin);
      }

      const raw = await readBody(req, 16 * 1024);
      let body: Record<string, unknown> = {};
      if (raw.length) {
        try {
          body = JSON.parse(raw.toString());
        } catch {
          return send(res, 400, { error: 'INVALID_JSON' }, origin);
        }
      }
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
      const out = await route(deps, { method: req.method ?? 'GET', path: url.pathname, body, headers, query: Object.fromEntries(url.searchParams), principal: devPrincipal(req) });
      return send(res, out.status, out.body, origin);
    } catch (e) {
      if ((e as Error).message === 'TOO_LARGE') return send(res, 413, { error: 'TOO_LARGE' }, origin);
      console.error('dev server error', (e as Error).message);
      return send(res, 500, { error: 'INTERNAL' }, origin);
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 8787, HOST, resolve));
  const port = (server.address() as AddressInfo).port;
  BASE = `http://localhost:${port}`;
  const deps = makeMemoryDeps({ baseUrl: BASE, acceptWaitMs: opts.acceptWaitMs ?? 15 * 60_000, seed: opts.seed });
  ref.deps = deps;
  (deps as { detector: unknown }).detector = new DevDetector();
  (deps as { clock: { now(): number } }).clock = { now: () => Date.now() + clockOffset };
  const sweeper = opts.sweep === false ? undefined : setInterval(() => void sweepExpiredHolds(deps), 60_000).unref();
  // Waves and no-movement timers (EventBridge Scheduler on AWS).
  const ticker = opts.sweep === false ? undefined : setInterval(() => void deps.timers.runDue(deps.clock.now()), 5_000).unref();

  return {
    server,
    deps,
    base: BASE,
    setClockOffset: (ms) => (clockOffset = ms),
    close: () =>
      new Promise((resolve, reject) => {
        if (sweeper) clearInterval(sweeper);
        if (ticker) clearInterval(ticker);
        server.close((e) => (e ? reject(e) : resolve()));
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dev = await startDevServer({ port: Number(process.env.PORT ?? 8787), acceptWaitMs: Number(process.env.ACCEPT_WAIT_MS ?? 15 * 60_000) });
  console.warn(`\n  DEV MODE API on ${dev.base}  (in-memory, fake seed data, fake triage, mock notifier)\n`);
}
