import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = new Map<string, unknown>();
vi.mock('idb-keyval', () => ({
  createStore: () => 'store',
  set: async (k: string, v: unknown) => void db.set(k, v),
  del: async (k: string) => void db.delete(k),
  entries: async () => [...db.entries()],
}));

const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
let failWith: { status: number; code: string } | Error | undefined;
vi.mock('../src/lib/api', async () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
    ) {
      super(code);
    }
  }
  return {
    ApiError,
    api: vi.fn(async (method: string, path: string, body?: Record<string, unknown>) => {
      calls.push({ method, path, body });
      if (path === '/config') return { serverNow: 1_000_000 };
      if (path === '/reports' && failWith) throw failWith instanceof Error ? failWith : new ApiError(failWith.status, failWith.code);
      if (path === '/reports/upload') return { upload: { url: 'u', fields: {} } };
      return {};
    }),
    presignedPost: vi.fn(async () => undefined),
  };
});

const R = await import('../src/lib/reports');
const { ApiError } = await import('../src/lib/api');

const ls = new Map<string, string>();
const nav = { onLine: true };
const sample = (id = 'r1') => ({ reportId: id, photo: new Blob(['x']), lat: 23.3302, lng: 85.3006, capturedAt: 5, childConcern: true });

beforeEach(() => {
  db.clear();
  ls.clear();
  calls.length = 0;
  failWith = undefined;
  nav.onLine = true;
  vi.stubGlobal('navigator', nav);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('offline report queue', () => {
  it('online: uploads the photo, submits the report and clears the queue', async () => {
    await R.queueReport(sample());
    expect(calls.map((c) => c.path)).toEqual(['/reports/upload', '/reports']);
    expect(calls[1]!.body).toMatchObject({ reportId: 'r1', lat: 23.3302, lng: 85.3006, capturedAt: 5, childConcern: true });
    expect(typeof calls[1]!.body!.statusToken).toBe('string');
    expect(await R.isPending('r1')).toBe(false);
  });

  it('sends the reporter taps with the report (they survive the offline queue)', async () => {
    nav.onLine = false;
    const taps = { peopleCount: 3, elderly: true, noCover: true, wetClothes: false, unresponsive: false, landmark: 'bus stand gate' };
    await R.queueReport({ ...sample(), taps });
    nav.onLine = true;
    await R.flushQueue();
    expect(calls[1]!.body).toMatchObject({ reportId: 'r1', taps });
  });

  it('offline: keeps the report in IndexedDB and sends nothing, then sends when back online', async () => {
    nav.onLine = false;
    await R.queueReport(sample());
    expect(calls).toHaveLength(0);
    expect(await R.isPending('r1')).toBe(true);
    nav.onLine = true;
    await R.flushQueue();
    expect(await R.isPending('r1')).toBe(false);
  });

  it('keeps reports on network errors, 5xx and 429, so they retry later', async () => {
    for (const f of [new TypeError('Failed to fetch'), { status: 503, code: 'BUSY_RETRY' }, { status: 429, code: 'THROTTLED' }]) {
      db.clear();
      failWith = f;
      await R.queueReport(sample());
      expect(await R.isPending('r1')).toBe(true);
    }
  });

  it('drops reports the server will never accept (4xx)', async () => {
    failWith = { status: 409, code: 'REPORT_EXISTS' };
    await R.queueReport(sample());
    expect(await R.isPending('r1')).toBe(false);
  });

  it('concurrent flushes share one run, so a report is never sent twice', async () => {
    nav.onLine = false;
    await R.queueReport(sample());
    nav.onLine = true;
    await Promise.all([R.flushQueue(), R.flushQueue(), R.flushQueue()]);
    expect(calls.filter((c) => c.path === '/reports')).toHaveLength(1);
  });

  it('retries on the online event, on focus and when the app becomes visible', async () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    nav.onLine = false;
    await R.queueReport(sample('a'));
    R.installQueueRetry();
    nav.onLine = true;
    for (const [target, ev] of [[win, 'online'], [win, 'focus'], [doc, 'visibilitychange']] as const) {
      calls.length = 0;
      db.set('a', { ...sample('a'), statusToken: 't' });
      target.dispatchEvent(new Event(ev));
      await R.flushQueue();
      await vi.waitFor(() => expect(db.has('a')).toBe(false));
      expect(calls.some((c) => c.path === '/reports')).toBe(true);
    }
  });
});

describe('my reports (this phone only)', () => {
  it('remembers the newest 20 reports with their status tokens', async () => {
    for (let i = 0; i < 22; i++) await R.queueReport(sample(`r${i}`));
    const mine = R.myReports();
    expect(mine).toHaveLength(20);
    expect(mine[0]!.reportId).toBe('r21');
    expect(R.findMyReport('r21')?.statusToken).toBeTruthy();
    expect(R.findMyReport('r0')).toBeUndefined();
  });

  it('survives corrupted local storage', () => {
    ls.set('wrd.myReports', '{not json');
    expect(R.myReports()).toEqual([]);
  });

  it('stores no location or photo in local storage', async () => {
    await R.queueReport(sample());
    expect(ls.get('wrd.myReports')).not.toMatch(/28\.6|77\.2|lat|lng/);
  });
});

describe('server time', () => {
  it('offsets the phone clock by the server time, and falls back to the phone clock on failure', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(400_000);
    await R.syncServerTime();
    expect(R.serverNow()).toBe(1_000_000);
    const { api } = await import('../src/lib/api');
    vi.mocked(api).mockRejectedValueOnce(new ApiError(500, 'X'));
    await R.syncServerTime();
    expect(R.serverNow()).toBe(400_000);
    vi.restoreAllMocks();
  });
});
