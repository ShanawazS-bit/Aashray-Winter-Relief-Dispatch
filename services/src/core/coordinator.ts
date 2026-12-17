import { ticketFreshness } from './fresh.js';
import { VEHICLE_TYPES, type VehicleType } from '../lib/food.js';
import { inBBox, parseBBox, viewportCells, ZONE_PRECISION, type BBox } from '../lib/geo.js';
import { pseudonymize } from '../lib/handoffCode.js';
import { ON_RUN_STATES, TERMINAL_STATES, type TicketState } from '../lib/states.js';
import { MAX_HEADCOUNT } from '../lib/triage.js';
import { requireGroup, type Principal } from './auth.js';
import { closeTicket } from './close.js';
import { HttpError } from './errors.js';
import type { Deps, Ticket } from './ports.js';

/** Official helpline details shown with every safeguarding escalation. */
export const HELPLINES = [
  { name: 'Emergency (police, fire, ambulance)', number: '112' },
  { name: 'Childline', number: '1098' },
  { name: "Women's helpline", number: '181' },
] as const;

/** Needs a human, statewide: shown in the queue whatever the map is looking at. */
const ATTENTION_STATES: TicketState[] = ['escalated', 'stale'];
export const QUEUE_LIMIT = 100;

const CLOSE_REASONS = {
  HELPED_CONFIRMED_BY_PHONE: 'closed_by_coordinator',
  DECLINED: 'declined',
  NOT_FOUND: 'not_found',
  DUPLICATE: 'closed_by_coordinator',
  FALSE_REPORT: 'closed_by_coordinator',
  HANDED_TO_AUTHORITIES: 'closed_by_coordinator',
  OTHER: 'closed_by_coordinator',
} as const satisfies Record<string, Extract<TicketState, 'declined' | 'not_found' | 'closed_by_coordinator'>>;

const coord = (deps: Deps, p: Principal) => ({ actorRole: 'coordinator' as const, actorPseudoId: pseudonymize(deps.config.pepper, p.userId) });

function view(deps: Deps, t: Ticket) {
  const f = ticketFreshness(t, deps.clock.now());
  // Never expose the task token, the code hash, or the quarantined raw image key.
  const { taskToken: _tok, handoff, rawImageKey: _raw, teamPosition, ...rest } = t;
  return {
    ...rest,
    // Only the current team's position, only while on a run (a withdrawn team's last fix is not theirs).
    teamPosition: teamPosition && ON_RUN_STATES.includes(t.status) && t.team?.includes(teamPosition.by) ? teamPosition : undefined,
    confidence: f.confidence,
    staleByClock: f.stale,
    ageMinutes: Math.floor(f.ageMs / 60_000),
    handoffCodeIssued: !!handoff,
    helplines: t.safeguarding ? HELPLINES : undefined,
  };
}

const qRank = (t: Ticket) => (t.queue === 'P0' ? 0 : t.status === 'escalated' ? 1 : 2);
const byUrgency = (a: Ticket, b: Ticket) => qRank(a) - qRank(b) || b.priority - a.priority;

function viewport(bbox: unknown): { box: BBox; cells: string[] } {
  const box = parseBBox(bbox);
  if (!box) throw new HttpError(400, 'BBOX_REQUIRED');
  const cells = viewportCells(box);
  if (!cells) throw new HttpError(400, 'VIEWPORT_TOO_LARGE');
  return { box, cells };
}

/**
 * Live map, coordinators only: open tickets inside the viewport, read from the geohash
 * cells that cover it (never "all tickets"). This is the only place exact locations of
 * many tickets are exposed.
 */
export async function coordinatorList(deps: Deps, p: Principal | undefined, bbox: unknown) {
  requireGroup(p, 'coordinator');
  const { box, cells } = viewport(bbox);
  const tickets = await deps.repo.listOpenInCells(cells);
  return tickets.filter((t) => inBBox(box, t)).sort(byUrgency).map((t) => view(deps, t));
}

/** Statewide tickets that need a coordinator (escalated or stale), newest first, capped. */
export async function coordinatorQueue(deps: Deps, p: Principal | undefined, queue?: string) {
  requireGroup(p, 'coordinator');
  if (queue !== undefined && queue !== 'P0' && queue !== 'P2') throw new HttpError(400, 'INVALID_QUEUE');
  // P0 is safeguarding only. Everything else needing a coordinator (including stale tickets) is P2.
  const tickets = await deps.repo.listByStatus(ATTENTION_STATES, { limit: QUEUE_LIMIT, queue: queue as 'P0' | 'P2' | undefined });
  return tickets.sort(byUrgency).map((t) => view(deps, t));
}

export async function coordinatorGet(deps: Deps, p: Principal | undefined, ticketId: string) {
  requireGroup(p, 'coordinator');
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');
  return {
    ...view(deps, t),
    // Only ever the blurred copy. Raw images are never shown to anyone.
    blurredImageUrl: t.blurredImageKey ? await deps.images.presignView(t.blurredImageKey) : null,
    events: await deps.repo.listEvents(ticketId),
  };
}

export async function coordinatorClose(deps: Deps, p: Principal | undefined, ticketId: string, body: Record<string, unknown>) {
  const who = requireGroup(p, 'coordinator');
  const reason = body.reason;
  if (typeof reason !== 'string' || !(reason in CLOSE_REASONS)) throw new HttpError(400, 'INVALID_REASON');
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');
  if (TERMINAL_STATES.has(t.status)) throw new HttpError(409, 'ALREADY_CLOSED');
  const to = CLOSE_REASONS[reason as keyof typeof CLOSE_REASONS];
  const closed = await closeTicket(deps, t, to, { ...coord(deps, who), reasonCode: `COORD_${reason}` }, {
    consumeSupply: reason === 'HELPED_CONFIRMED_BY_PHONE',
    closeReason: reason,
  });
  if (!closed) throw new HttpError(409, 'CONFLICT');
  return { status: to };
}

/**
 * Send an escalated or stale ticket back to dispatch. A coordinator's confirmation resets
 * the freshness clock. Safeguarding tickets can never be sent to volunteer dispatch.
 */
export async function coordinatorRequeue(deps: Deps, p: Principal | undefined, ticketId: string, body: Record<string, unknown>) {
  const who = requireGroup(p, 'coordinator');
  const t = await deps.repo.getTicket(ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');
  if (t.safeguarding) throw new HttpError(409, 'SAFEGUARDING_NOT_DISPATCHABLE');
  if (t.status !== 'escalated' && t.status !== 'stale') throw new HttpError(409, 'NOT_REQUEUEABLE');

  let triage = t.triage;
  let urgency = t.urgency;
  if (!triage || !urgency) {
    const headcount = Number(body.headcount);
    const u = Number(body.urgency);
    if (!Number.isInteger(headcount) || headcount < 1 || headcount > MAX_HEADCOUNT || ![1, 2, 3].includes(u)) {
      throw new HttpError(400, 'MANUAL_TRIAGE_REQUIRED');
    }
    urgency = u as 1 | 2 | 3;
    triage = {
      headcount,
      landmarks: [],
      imageUsable: !!t.blurredImageKey,
      observations: {
        appearsUnresponsive: false,
        visibleInjury: false,
        noWarmCoverings: false,
        elderlyPresent: false,
        possibleMinor: false,
        traffickingIndicators: false,
      },
    };
  }
  const now = deps.clock.now();
  const attempt = t.dispatchAttempt + 1;
  const updated = await deps.repo.transition({
    ticketId,
    from: [t.status],
    expectedVersion: t.version,
    to: 'triaged',
    set: { triage, urgency, lastConfirmedAt: now, dispatchAttempt: attempt, priority: urgency * 10 + 5 },
    remove: ['queue', 'escalationReason'],
    event: { ...coord(deps, who), reasonCode: 'COORD_REQUEUE' },
    nowMs: now,
  });
  if (!updated) throw new HttpError(409, 'CONFLICT');
  await deps.workflow.start(ticketId, attempt, true);
  return { status: 'triaged' };
}

export async function coordinatorVolunteers(deps: Deps, p: Principal | undefined) {
  requireGroup(p, 'coordinator');
  return deps.repo.listVolunteers();
}

export async function coordinatorApprove(deps: Deps, p: Principal | undefined, volunteerId: string, body: Record<string, unknown>) {
  requireGroup(p, 'coordinator');
  const approved = body.approved !== false;
  if (body.vehicleType !== undefined && !(VEHICLE_TYPES as readonly unknown[]).includes(body.vehicleType)) throw new HttpError(400, 'INVALID_VEHICLE');
  const current = await deps.repo.getVolunteer(volunteerId);
  if (!current) throw new HttpError(404, 'NOT_FOUND');
  // Donors list food; they are never verified for runs and carry nothing.
  const donor = current.kind === 'donor';
  const verified = !donor && body.verified === true;
  const kind = donor ? 'donor' : body.kind === 'partner_vehicle' ? 'partner_vehicle' : 'volunteer';
  // The coordinator checks the vehicle: nobody can claim a van to get bulk runs.
  const vehicleType: VehicleType = donor ? 'NONE' : ((body.vehicleType as VehicleType | undefined) ?? current.vehicleType ?? 'NONE');
  if (!(await deps.repo.setVolunteerApproval(volunteerId, approved, verified, kind, vehicleType))) throw new HttpError(409, 'CONFLICT');
  return { volunteerId, approved, verified, kind, vehicleType };
}

/** Supply inside the map viewport. */
export async function coordinatorSupply(deps: Deps, p: Principal | undefined, bbox: unknown) {
  requireGroup(p, 'coordinator');
  const { box, cells } = viewport(bbox);
  const zones = [...new Set(cells.map((c) => c.slice(0, ZONE_PRECISION)))];
  return (await deps.repo.listSupplyInZones(zones)).filter((s) => inBBox(box, s));
}
