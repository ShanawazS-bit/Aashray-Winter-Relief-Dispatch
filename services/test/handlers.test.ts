import type { APIGatewayProxyEvent } from 'aws-lambda';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMemoryDeps, type MemoryDeps } from '../src/adapters/memory/deps.js';

let deps: MemoryDeps;
vi.mock('../src/adapters/aws/deps.js', () => ({ awsDeps: async () => deps }));

const { makeApiHandler, principalFrom } = await import('../src/handlers/api.js');
const steps = await import('../src/handlers/steps.js');

function event(p: Partial<APIGatewayProxyEvent> & { claims?: Record<string, string> }): APIGatewayProxyEvent {
  const { claims, ...rest } = p;
  return {
    httpMethod: 'GET',
    path: '/config',
    headers: {},
    body: null,
    isBase64Encoded: false,
    requestContext: { authorizer: claims ? { claims } : undefined },
    ...rest,
  } as unknown as APIGatewayProxyEvent;
}

beforeEach(() => {
  deps = makeMemoryDeps();
  process.env.ALLOWED_ORIGIN = 'https://app.example,http://localhost:5173';
});

describe('principalFrom (Cognito claims only)', () => {
  it('returns no principal without a verified sub claim', () => {
    expect(principalFrom(event({}))).toBeUndefined();
    expect(principalFrom(event({ claims: { 'cognito:groups': 'coordinator' } }))).toBeUndefined();
  });

  it('parses groups in the formats API Gateway passes them, and ignores unknown groups', () => {
    for (const raw of ['coordinator,volunteer', '[coordinator volunteer]', 'coordinator, volunteer, admin']) {
      const p = principalFrom(event({ claims: { sub: 'u1', 'cognito:groups': raw } }));
      expect(p?.groups.sort()).toEqual(['coordinator', 'volunteer']);
    }
  });

  it('does not treat a group name substring as membership', () => {
    const p = principalFrom(event({ claims: { sub: 'u1', 'cognito:groups': 'notcoordinator' } }));
    expect(p?.groups).toEqual([]);
  });

  it('reads shelterId and display name; empty shelterId is treated as absent', () => {
    expect(principalFrom(event({ claims: { sub: 'u1', given_name: 'Asha', 'custom:shelterId': 'shelter-fake-01' } }))).toMatchObject({
      userId: 'u1',
      displayName: 'Asha',
      shelterId: 'shelter-fake-01',
    });
    expect(principalFrom(event({ claims: { sub: 'u1', 'custom:shelterId': '' } }))?.shelterId).toBeUndefined();
  });

  it('ignores identity sent in request headers', () => {
    const p = principalFrom(event({ headers: { 'x-dev-user': 'coord', 'x-dev-role': 'coordinator' } }));
    expect(p).toBeUndefined();
  });
});

describe('makeApiHandler', () => {
  const publicApi = makeApiHandler(['public']);

  it('routes, returns JSON and never lets responses be cached', async () => {
    const r = await publicApi(event({ headers: { origin: 'https://app.example' } }));
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ emergencyNumber: '112' });
    expect(r.headers).toMatchObject({ 'cache-control': 'no-store', 'content-type': 'application/json', 'access-control-allow-origin': 'https://app.example' });
  });

  it('echoes only allow-listed origins', async () => {
    const second = await publicApi(event({ headers: { Origin: 'http://localhost:5173' } }));
    expect(second.headers?.['access-control-allow-origin']).toBe('http://localhost:5173');
    const evil = await publicApi(event({ headers: { origin: 'https://evil.example' } }));
    expect(evil.headers?.['access-control-allow-origin']).toBe('https://app.example');
  });

  it('rejects bodies over 16 KB before parsing', async () => {
    const r = await publicApi(event({ httpMethod: 'POST', path: '/reports', body: 'x'.repeat(16 * 1024 + 1) }));
    expect(r.statusCode).toBe(413);
  });

  it('rejects invalid JSON with 400', async () => {
    const r = await publicApi(event({ httpMethod: 'POST', path: '/reports', body: '{not json' }));
    expect(r).toMatchObject({ statusCode: 400, body: '{"error":"INVALID_JSON"}' });
  });

  it('decodes base64 bodies and treats arrays as an empty body', async () => {
    const body = Buffer.from(JSON.stringify({ reportId: 'not-a-uuid' })).toString('base64');
    const r = await publicApi(event({ httpMethod: 'POST', path: '/reports/upload', body, isBase64Encoded: true }));
    expect(r.statusCode).toBe(400);
    const arr = await publicApi(event({ httpMethod: 'POST', path: '/reports/upload', body: '[1,2]' }));
    expect(arr.statusCode).toBe(400);
  });

  it('serves only the routes of its own group', async () => {
    const r = await publicApi(event({ path: '/coordinator/tickets', claims: { sub: 'c1', 'cognito:groups': 'coordinator' } }));
    expect(r.statusCode).toBe(404);
    const coord = await makeApiHandler(['coordinator'])(event({ path: '/coordinator/queue', claims: { sub: 'c1', 'cognito:groups': 'coordinator' } }));
    expect(coord.statusCode).toBe(200);
  });

  it('a signed-in volunteer cannot reach coordinator routes through the coordinator function', async () => {
    const r = await makeApiHandler(['coordinator'])(event({ path: '/coordinator/tickets', claims: { sub: 'v1', 'cognito:groups': 'volunteer' } }));
    expect(r.statusCode).toBe(403);
  });

  it('turns unexpected errors into a generic 500 without leaking detail', async () => {
    vi.spyOn(deps.clock, 'now').mockImplementation(() => {
      throw new Error('secret internal detail');
    });
    const r = await publicApi(event({}));
    expect(r).toMatchObject({ statusCode: 500, body: '{"error":"INTERNAL"}' });
  });
});

describe('step handlers', () => {
  it('reject ticket ids that are not UUIDs', async () => {
    await expect(steps.blur({ ticketId: '../etc' })).rejects.toThrow('bad input');
    await expect(steps.match({ ticketId: 42 as unknown as string })).rejects.toThrow('bad input');
  });

  it('awaitAccept requires a task token', async () => {
    await expect(steps.awaitAccept({ ticketId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow('missing token');
  });

  it('sweep reports how many holds it released', async () => {
    expect(await steps.sweep()).toEqual({ released: 0 });
  });
});
