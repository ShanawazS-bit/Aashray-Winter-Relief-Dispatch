import { createStore, del, entries, set } from 'idb-keyval';
import { api, ApiError, presignedPost } from './api';
import { randomToken } from './image';

/**
 * Offline queue in IndexedDB. Retries on the `online` event and on app focus.
 * Does not depend on Background Sync (unreliable on iOS).
 */
const store = createStore('wrd-reports', 'pending');
const MINE = 'wrd.myReports';

export interface PendingReport {
  reportId: string;
  statusToken: string;
  photo: Blob;
  lat: number;
  lng: number;
  capturedAt: number;
  childConcern: boolean;
  /** The reporter's answers; the server turns them into urgency with fixed rules. */
  taps?: Taps;
}

export interface Taps {
  peopleCount: number;
  elderly: boolean;
  noCover: boolean;
  wetClothes: boolean;
  unresponsive: boolean;
  landmark?: string;
}

export interface MyReport {
  reportId: string;
  statusToken: string;
  createdAt: number;
}

export function myReports(): MyReport[] {
  try {
    return JSON.parse(localStorage.getItem(MINE) ?? '[]');
  } catch {
    return [];
  }
}

export function findMyReport(reportId: string) {
  return myReports().find((r) => r.reportId === reportId);
}

export async function queueReport(r: Omit<PendingReport, 'reportId' | 'statusToken'> & { reportId: string }) {
  const full: PendingReport = { ...r, statusToken: randomToken() };
  await set(full.reportId, full, store);
  const mine = [{ reportId: full.reportId, statusToken: full.statusToken, createdAt: Date.now() }, ...myReports()].slice(0, 20);
  localStorage.setItem(MINE, JSON.stringify(mine));
  await flushQueue(); // returns at once when offline; the queue retries on online/focus
  return full.reportId;
}

export async function isPending(reportId: string) {
  return (await entries<string, PendingReport>(store)).some(([k]) => k === reportId);
}

let flushing: Promise<void> | null = null;
export function flushQueue(): Promise<void> {
  if (!navigator.onLine) return Promise.resolve();
  flushing ??= doFlush().finally(() => (flushing = null));
  return flushing;
}

async function doFlush() {
  {
    for (const [id, r] of await entries<string, PendingReport>(store)) {
      try {
        const { upload } = await api<{ upload: { url: string; fields: Record<string, string> } }>('POST', '/reports/upload', { reportId: id }, { auth: false });
        await presignedPost(upload, r.photo);
        await api('POST', '/reports', { reportId: id, statusToken: r.statusToken, lat: r.lat, lng: r.lng, capturedAt: r.capturedAt, childConcern: r.childConcern, ...(r.taps && { taps: r.taps }) }, { auth: false });
        await del(id, store);
      } catch (e) {
        // Client errors will never succeed on retry: drop them. Network/5xx: keep for later.
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) await del(id, store);
      }
    }
  }
}

export function installQueueRetry() {
  window.addEventListener('online', () => void flushQueue());
  window.addEventListener('focus', () => void flushQueue());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flushQueue();
  });
  void flushQueue();
}

/** Server time offset so capturedAt is not at the mercy of the phone clock. */
let offset = 0;
export async function syncServerTime() {
  try {
    const t0 = Date.now();
    const { serverNow } = await api<{ serverNow: number }>('GET', '/config', undefined, { auth: false });
    offset = serverNow - (t0 + (Date.now() - t0) / 2);
  } catch {
    offset = 0;
  }
}
export const serverNow = () => Date.now() + offset;
