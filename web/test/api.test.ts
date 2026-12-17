import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/auth', () => ({ authHeaders: vi.fn(async () => ({ authorization: 'Bearer staff-token' })) }));
const { api, ApiError, errorText, presignedPost, ERRORS, cancelReport } = await import('../src/lib/api');
const auth = await import('../src/lib/auth');

const fetchMock = vi.fn();
const reply = (status: number, body?: unknown) => new Response(body === undefined ? '' : JSON.stringify(body), { status });

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(auth.authHeaders).mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('api()', () => {
  it('citizen calls send no auth header and never touch the auth module', async () => {
    fetchMock.mockResolvedValue(reply(200, { serverNow: 1 }));
    expect(await api('GET', '/config', undefined, { auth: false })).toEqual({ serverNow: 1 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:8787/config');
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined });
    expect(init.headers).toEqual({});
    expect(auth.authHeaders).not.toHaveBeenCalled();
  });

  it('staff calls carry the Cognito token and JSON bodies', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    await api('POST', '/volunteer/register', { a: 1 });
    const init = fetchMock.mock.calls[0]![1];
    expect(init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer staff-token' });
    expect(init.body).toBe('{"a":1}');
  });

  it('a reporter cancel sends only the status token: no staff auth, no body', async () => {
    fetchMock.mockResolvedValue(reply(200, { state: 'Resolved' }));
    await cancelReport('r-1', 'tok');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:8787/reports/r-1/cancel');
    expect(init).toMatchObject({ method: 'POST', headers: { 'x-status-token': 'tok' }, body: undefined });
    expect(auth.authHeaders).not.toHaveBeenCalled();
    for (const code of ['NOT_CANCELLABLE', 'OTHERS_REPORTED', 'SAFEGUARDING_NOT_CANCELLABLE']) expect(ERRORS[code]).toBeTruthy();
  });

  it('maps error bodies to ApiError codes, with an HTTP_ fallback', async () => {
    fetchMock.mockResolvedValueOnce(reply(403, { error: 'NOT_APPROVED' })).mockResolvedValueOnce(reply(502));
    await expect(api('GET', '/volunteer/tickets')).rejects.toMatchObject({ status: 403, code: 'NOT_APPROVED' });
    await expect(api('GET', '/volunteer/tickets')).rejects.toMatchObject({ status: 502, code: 'HTTP_502' });
  });

  it('handles empty success bodies', async () => {
    fetchMock.mockResolvedValue(reply(200));
    expect(await api('POST', '/x', undefined, { auth: false })).toBeUndefined();
  });
});

describe('presignedPost()', () => {
  it('sends policy fields before the file, as S3 requires', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await presignedPost({ url: 'https://s3.example/bucket', fields: { key: 'raw/r.jpg', Policy: 'p' } }, new Blob(['x'], { type: 'image/jpeg' }));
    const form = fetchMock.mock.calls[0]![1].body as FormData;
    expect([...form.keys()]).toEqual(['key', 'Policy', 'file']);
  });

  it('throws UPLOAD_FAILED when S3 rejects (for example, too large)', async () => {
    fetchMock.mockResolvedValue(reply(400));
    await expect(presignedPost({ url: 'u', fields: {} }, new Blob(['x']))).rejects.toMatchObject({ code: 'UPLOAD_FAILED', status: 400 });
  });
});

describe('errorText()', () => {
  it('gives friendly text for known codes, the code for unknown ones, and a network message otherwise', () => {
    expect(errorText(new ApiError(403, 'NOT_APPROVED'))).toBe(ERRORS.NOT_APPROVED);
    expect(errorText(new ApiError(500, 'WEIRD'))).toBe('Error: WEIRD');
    expect(errorText(new TypeError('Failed to fetch'))).toMatch(/Network problem/);
  });
});
