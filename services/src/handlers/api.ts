import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { awsDeps } from '../adapters/aws/deps.js';
import type { Group, Principal } from '../core/auth.js';
import { route, type RouteGroup } from '../core/router.js';
import { log } from '../lib/log.js';

const MAX_BODY = 16 * 1024;
const GROUPS: Group[] = ['volunteer', 'coordinator', 'caretaker', 'donor'];

/** Principal comes ONLY from the Cognito authorizer's verified claims. */
export function principalFrom(event: APIGatewayProxyEvent): Principal | undefined {
  const claims = event.requestContext.authorizer?.claims as Record<string, string> | undefined;
  if (!claims?.sub) return undefined;
  const raw = claims['cognito:groups'] ?? '';
  const groups = GROUPS.filter((g) => raw.replace(/[[\]]/g, '').split(/[\s,]+/).includes(g));
  return { userId: claims.sub, groups, displayName: claims.given_name ?? claims.name, shelterId: claims['custom:shelterId'] || undefined };
}

export function makeApiHandler(groups: RouteGroup[]) {
  return async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    const allowed = (process.env.ALLOWED_ORIGIN ?? '').split(',');
    const origin = event.headers?.origin ?? event.headers?.Origin ?? '';
    const headers = {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      vary: 'Origin',
      'access-control-allow-origin': allowed.includes(origin) ? origin : (allowed[0] ?? ''),
      'access-control-allow-headers': 'content-type,authorization,x-status-token',
    };
    try {
      if ((event.body?.length ?? 0) > MAX_BODY) return { statusCode: 413, headers, body: '{"error":"TOO_LARGE"}' };
      let body: Record<string, unknown> = {};
      if (event.body) {
        try {
          const parsed = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
        } catch {
          return { statusCode: 400, headers, body: '{"error":"INVALID_JSON"}' };
        }
      }
      const lower: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(event.headers ?? {})) lower[k.toLowerCase()] = v;
      const res = await route(await awsDeps(), { method: event.httpMethod, path: event.path, body, headers: lower, query: event.queryStringParameters ?? {}, principal: principalFrom(event) }, groups);
      return { statusCode: res.status, headers, body: JSON.stringify(res.body) };
    } catch (e) {
      log.error('unhandled', { errorName: (e as Error).name });
      return { statusCode: 500, headers, body: '{"error":"INTERNAL"}' };
    }
  };
}
