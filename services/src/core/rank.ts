import { zonesAround } from '../lib/geo.js';
import { log } from '../lib/log.js';
import { rankSupply } from '../lib/match.js';
import { rankByTravel } from '../lib/routes.js';
import { StepError } from './errors.js';
import type { Deps, Ticket } from './ports.js';

/**
 * The supply a ticket may get, best first: code checks the hard stock facts, Cedar decides
 * (both must allow), then Amazon Location orders by road travel time. Used by the match step,
 * and by a food booking to hold meal point space ahead.
 */
export async function rankForTicket(deps: Deps, t: Ticket, now: number) {
  const ticketId = t.ticketId;
  const headcount = t.food ? t.food.portions : (t.triage?.headcount ?? 1);
  const food = t.food && {
    packaging: t.food.packaging,
    portions: t.food.portions,
    safeUntil: t.food.safeUntil,
  };
  // Only the 3x3 block of zones around the ticket (>= 19.5 km each way, more than MAX_MATCH_KM),
  // and only stock the index says is dispatchable. rankSupply re-checks eligibility in code.
  const nearby = await deps.repo.listSupplyInZones(zonesAround(t.lat, t.lng), { dispatchableAt: now });
  const prefiltered = rankSupply(nearby, { lat: t.lat, lng: t.lng, headcount, food }, now);
  let decisions: boolean[];
  try {
    decisions = await deps.policy.allowed({ ticketId, headcount, safeguarding: t.safeguarding, nightRun: false, food }, prefiltered, now);
  } catch {
    throw new StepError('POLICY_UNAVAILABLE'); // fail closed: a coordinator decides instead
  }
  const allowed = prefiltered.filter((_, i) => decisions[i] === true);
  return rankByTravel(deps.routes, t, allowed, (reason) => log.warn('ranking by straight line', { ticketId, reason }));
}
