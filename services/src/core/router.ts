import type { Principal } from './auth.js';
import * as C from './coordinator.js';
import { HttpError } from './errors.js';
import type { Deps } from './ports.js';
import { cancelReport, getStatus, requestUpload, submitReport } from './report.js';
import * as F from './food.js';
import * as S from './supply.js';
import * as V from './volunteer.js';

export interface ApiRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
  headers: Record<string, string | undefined>;
  /** Query string parameters. Reads only: nothing in a query string changes state. */
  query?: Record<string, string | undefined>;
  principal?: Principal;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

type Handler = (deps: Deps, req: ApiRequest, params: string[]) => Promise<unknown>;

export type RouteGroup = 'public' | 'volunteer' | 'coordinator' | 'caretaker' | 'donor';

interface Route {
  group: RouteGroup;
  method: 'GET' | 'POST';
  pattern: RegExp;
  handler: Handler;
}

const ID = '([0-9a-f-]{36})';
const VOL_ID = '([A-Za-z0-9_-]{1,64})';

/**
 * Every state change is a POST. No GET changes state: link previews can fire GETs,
 * so accept/decline links open a confirm page that sends a POST.
 */
export const ROUTES: Route[] = [
  { group: 'public', method: 'GET', pattern: /^\/config$/, handler: async (d) => ({ serverNow: d.clock.now(), emergencyNumber: '112' }) },
  { group: 'public', method: 'POST', pattern: /^\/reports\/upload$/, handler: (d, r) => requestUpload(d, r.body) },
  { group: 'public', method: 'POST', pattern: /^\/reports$/, handler: (d, r) => submitReport(d, r.body) },
  {
    group: 'public',
    method: 'GET',
    pattern: new RegExp(`^/reports/${ID}/status$`),
    handler: (d, r, [id]) => getStatus(d, id!, r.headers['x-status-token']),
  },
  { group: 'public', method: 'POST', pattern: new RegExp(`^/reports/${ID}/cancel$`), handler: (d, r, [id]) => cancelReport(d, id!, r.headers['x-status-token']) },

  { group: 'donor', method: 'POST', pattern: /^\/donor\/register$/, handler: (d, r) => F.registerDonor(d, r.principal, r.body) },
  { group: 'donor', method: 'GET', pattern: /^\/donor\/me$/, handler: (d, r) => F.getDonorMe(d, r.principal) },
  { group: 'donor', method: 'POST', pattern: /^\/donor\/listings\/upload$/, handler: (d, r) => F.requestListingUpload(d, r.principal, r.body) },
  { group: 'donor', method: 'POST', pattern: /^\/donor\/listings$/, handler: (d, r) => F.createListing(d, r.principal, r.body) },
  { group: 'donor', method: 'GET', pattern: /^\/donor\/listings$/, handler: (d, r) => F.listDonorListings(d, r.principal) },
  { group: 'donor', method: 'POST', pattern: new RegExp(`^/donor/listings/${ID}/ready$`), handler: (d, r, [id]) => F.markReady(d, r.principal, id!) },
  { group: 'volunteer', method: 'POST', pattern: /^\/volunteer\/register$/, handler: (d, r) => V.registerVolunteer(d, r.principal) },
  { group: 'volunteer', method: 'GET', pattern: /^\/volunteer\/me$/, handler: (d, r) => V.getMe(d, r.principal) },
  { group: 'volunteer', method: 'POST', pattern: /^\/volunteer\/buddy\/invite$/, handler: (d, r) => V.buddyInvite(d, r.principal) },
  { group: 'volunteer', method: 'POST', pattern: /^\/volunteer\/buddy\/join$/, handler: (d, r) => V.buddyJoin(d, r.principal, r.body) },
  { group: 'volunteer', method: 'POST', pattern: /^\/volunteer\/buddy\/leave$/, handler: (d, r) => V.buddyLeave(d, r.principal) },
  { group: 'volunteer', method: 'GET', pattern: /^\/volunteer\/tickets$/, handler: (d, r) => V.listOpenTickets(d, r.principal, r.query?.near) },
  { group: 'volunteer', method: 'GET', pattern: new RegExp(`^/volunteer/tickets/${ID}$`), handler: (d, r, [id]) => V.getVolunteerTicket(d, r.principal, id!) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/accept$`), handler: (d, r, [id]) => V.acceptTicket(d, r.principal, id!) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/withdraw$`), handler: (d, r, [id]) => V.withdrawFromTicket(d, r.principal, id!) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/progress$`), handler: (d, r, [id]) => V.progressTicket(d, r.principal, id!, r.body) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/position$`), handler: (d, r, [id]) => V.reportPosition(d, r.principal, id!, r.body) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/dropoff-upload$`), handler: (d, r, [id]) => V.requestDropoffUpload(d, r.principal, id!) },
  { group: 'volunteer', method: 'POST', pattern: new RegExp(`^/volunteer/tickets/${ID}/close$`), handler: (d, r, [id]) => V.closeByVolunteer(d, r.principal, id!, r.body) },

  { group: 'caretaker', method: 'GET', pattern: /^\/caretaker\/incoming$/, handler: (d, r) => V.caretakerIncoming(d, r.principal) },
  { group: 'caretaker', method: 'GET', pattern: /^\/caretaker\/stock$/, handler: (d, r) => S.caretakerStock(d, r.principal) },
  { group: 'caretaker', method: 'POST', pattern: /^\/caretaker\/stock$/, handler: (d, r) => S.caretakerSetStock(d, r.principal, r.body) },
  { group: 'caretaker', method: 'POST', pattern: new RegExp(`^/caretaker/tickets/${ID}/code$`), handler: (d, r, [id]) => V.caretakerIssueCode(d, r.principal, id!) },

  { group: 'coordinator', method: 'GET', pattern: /^\/coordinator\/tickets$/, handler: (d, r) => C.coordinatorList(d, r.principal, r.query?.bbox) },
  { group: 'coordinator', method: 'GET', pattern: /^\/coordinator\/queue$/, handler: (d, r) => C.coordinatorQueue(d, r.principal, r.query?.queue) },
  { group: 'coordinator', method: 'GET', pattern: new RegExp(`^/coordinator/tickets/${ID}$`), handler: (d, r, [id]) => C.coordinatorGet(d, r.principal, id!) },
  { group: 'coordinator', method: 'POST', pattern: new RegExp(`^/coordinator/tickets/${ID}/close$`), handler: (d, r, [id]) => C.coordinatorClose(d, r.principal, id!, r.body) },
  { group: 'coordinator', method: 'POST', pattern: new RegExp(`^/coordinator/tickets/${ID}/requeue$`), handler: (d, r, [id]) => C.coordinatorRequeue(d, r.principal, id!, r.body) },
  { group: 'coordinator', method: 'GET', pattern: /^\/coordinator\/volunteers$/, handler: (d, r) => C.coordinatorVolunteers(d, r.principal) },
  { group: 'coordinator', method: 'POST', pattern: new RegExp(`^/coordinator/volunteers/${VOL_ID}/approve$`), handler: (d, r, [id]) => C.coordinatorApprove(d, r.principal, id!, r.body) },
  { group: 'coordinator', method: 'GET', pattern: /^\/coordinator\/supply$/, handler: (d, r) => C.coordinatorSupply(d, r.principal, r.query?.bbox) },
  { group: 'coordinator', method: 'POST', pattern: new RegExp(`^/coordinator/supply/${VOL_ID}/stock$`), handler: (d, r, [id]) => S.coordinatorSetStock(d, r.principal, id!, r.body) },
];

export async function route(deps: Deps, req: ApiRequest, groups?: RouteGroup[]): Promise<ApiResponse> {
  try {
    for (const r of ROUTES) {
      if (groups && !groups.includes(r.group)) continue;
      if (r.method !== req.method) continue;
      const m = r.pattern.exec(req.path);
      if (!m) continue;
      const body = await r.handler(deps, req, m.slice(1));
      return { status: 200, body };
    }
    return { status: 404, body: { error: 'NOT_FOUND' } };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.code } };
    throw e;
  }
}
