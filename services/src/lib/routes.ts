/**
 * Ranking by travel time. Amazon Location gives road travel times; when it cannot (error, no
 * route), the straight-line estimate is used. Routing only ORDERS candidates that the rules
 * and Cedar already allowed: it never makes anything eligible, so falling back is safe.
 */
import { haversineKm, type LatLng } from './geo.js';

export interface Leg {
  meters: number;
  seconds: number;
  /** True when this is the straight-line estimate, not a road route. */
  estimated: boolean;
}

export interface RouteRanker {
  /** One entry per destination, in order; undefined where no route was found. */
  travel(origin: LatLng, destinations: LatLng[]): Promise<(Omit<Leg, 'estimated'> | undefined)[]>;
}

/** Conservative urban estimate: roads are ~1.3x the straight line, at 15 km/h. */
export const ROAD_FACTOR = 1.3;
export const ESTIMATE_KMH = 15;

export function straightLineLeg(a: LatLng, b: LatLng): Leg {
  const km = haversineKm(a, b) * ROAD_FACTOR;
  return { meters: Math.round(km * 1000), seconds: Math.round((km / ESTIMATE_KMH) * 3600), estimated: true };
}

/** Local and test ranker: the straight-line estimate, as a router would return it. */
export class StraightLineRouter implements RouteRanker {
  calls = 0;
  fail = false;
  async travel(origin: LatLng, destinations: LatLng[]) {
    this.calls++;
    if (this.fail) throw new Error('routes down');
    return destinations.map((d) => {
      const { meters, seconds } = straightLineLeg(origin, d);
      return { meters, seconds };
    });
  }
}

/** Route at most this many candidates per match: bounds cost (billed per origin-destination pair). */
export const MAX_ROUTED = 10;

/**
 * Attach a travel leg to each candidate and sort: shelter beds first (a bed beats a blanket),
 * then by travel time. Candidates past MAX_ROUTED keep their straight-line order at the end.
 */
export async function rankByTravel<C extends { item: LatLng & { type: string } }>(
  router: RouteRanker,
  origin: LatLng,
  candidates: C[],
  onFallback: (reason: string) => void = () => {},
): Promise<(C & { leg: Leg })[]> {
  const head = candidates.slice(0, MAX_ROUTED);
  const tail = candidates.slice(MAX_ROUTED);
  let legs: (Omit<Leg, 'estimated'> | undefined)[] = [];
  if (head.length > 0) {
    try {
      legs = await router.travel(origin, head.map((c) => c.item));
    } catch {
      onFallback('ROUTES_UNAVAILABLE');
    }
  }
  const routed = head.map((c, i) => ({ ...c, leg: legs[i] ? { ...legs[i]!, estimated: false } : straightLineLeg(origin, c.item) }));
  routed.sort((a, b) => {
    if (a.item.type !== b.item.type) return a.item.type === 'shelter_bed' ? -1 : 1;
    return a.leg.seconds - b.leg.seconds;
  });
  return [...routed, ...tail.map((c) => ({ ...c, leg: straightLineLeg(origin, c.item) }))];
}
