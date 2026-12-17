import { minutesSinceCooked, type Packaging } from './food.js';
import { haversineKm } from './geo.js';

/** meal_point: a fixed place that serves food (shelter kitchen or hunger spot); `available` is portions it can take tonight. */
export type SupplyType = 'shelter_bed' | 'blanket_bundle' | 'meal_point';

export interface SupplyItem {
  itemId: string;
  type: SupplyType;
  name: string;
  lat: number;
  lng: number;
  available: number;
  /** Epoch ms when the shelter last confirmed its count. */
  lastConfirmed: number;
  /** True for every demo record: all shelters and supplies are fake seed data. */
  fakeSeed: true;
  /** Geohash precision-4 zone. Partition key of the Supply `byZone` index; hold items have none. */
  zone: string;
  /** False when a shelter or depot is closed for the night. Missing means active. */
  active?: boolean;
  /** Epoch ms after which the item must not be dispatched (for perishable stock). */
  safeUntil?: number;
  /** Bed slot sharding: stock lives in this many shard items; `available` is their sum on read. */
  shards?: number;
  /** meal_point only: has the headcount and utensils to serve bulk vessels at once. */
  servesBulk?: boolean;
  /** meal_point only: what kind of place it is. */
  place?: 'shelter' | 'hunger_spot';
  /** meal_point only: the shelter or spot whose caretaker confirms receipt. */
  placeId?: string;
}

export const MAX_MATCH_KM = 12;
/** Supply not confirmed within this window needs a re-confirm before dispatch (flagged, not blocked). */
export const CONFIRM_FRESH_MS = 6 * 60 * 60_000;

export interface MatchContext {
  lat: number;
  lng: number;
  headcount: number;
  /** Set for a food run: only meal points, sized by portions, bulk only where it can be served. */
  food?: { packaging: Packaging; portions: number; cookedAt: number; maxMinutesSinceCooked: number };
}

/**
 * Deterministic eligibility. This is the seam where Cedar (Verified Permissions)
 * will plug in later: same inputs, computed context, boolean out.
 */
export function isEligible(item: SupplyItem, ctx: MatchContext & { distanceKm: number; nowMs: number }): boolean {
  // A report never gets a meal point; a food run gets nothing else.
  if ((item.type === 'meal_point') !== (ctx.food !== undefined)) return false;
  if (ctx.food) {
    if (minutesSinceCooked(ctx.food.cookedAt, ctx.nowMs) >= ctx.food.maxMinutesSinceCooked) return false;
    if (ctx.food.packaging === 'BULK_VESSELS' && item.servesBulk !== true) return false;
    if (item.available < ctx.food.portions) return false;
  }
  if (item.active === false) return false;
  if (item.safeUntil !== undefined && item.safeUntil <= ctx.nowMs) return false;
  if (item.available < 1) return false;
  if (ctx.distanceKm > MAX_MATCH_KM) return false;
  if (item.type === 'shelter_bed' && item.available < quantityFor(item.type, ctx.headcount)) return false;
  return true;
}

export function quantityFor(type: SupplyType, headcount: number): number {
  const n = Math.max(1, headcount);
  if (type === 'meal_point') return n; // portions
  return type === 'shelter_bed' ? n : Math.ceil(n / 2); // one blanket bundle serves two people
}

export interface RankedCandidate {
  item: SupplyItem;
  distanceKm: number;
  quantity: number;
  needsReconfirm: boolean;
}

/** Shelter beds first (a bed beats a blanket), then by distance. */
export function rankSupply(items: SupplyItem[], ctx: MatchContext, nowMs: number): RankedCandidate[] {
  return items
    .map((item) => ({ item, distanceKm: haversineKm(ctx, item) }))
    .filter(({ item, distanceKm }) => isEligible(item, { ...ctx, distanceKm, nowMs }))
    .map(({ item, distanceKm }) => ({
      item,
      distanceKm,
      quantity: quantityFor(item.type, ctx.food ? ctx.food.portions : ctx.headcount),
      needsReconfirm: nowMs - item.lastConfirmed > CONFIRM_FRESH_MS,
    }))
    .sort((a, b) => {
      if (a.item.type !== b.item.type) return a.item.type === 'shelter_bed' ? -1 : 1;
      return a.distanceKm - b.distanceKm;
    });
}
