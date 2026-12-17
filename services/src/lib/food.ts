/**
 * Food rescue rules (pure). A donor lists surplus food; the listing becomes a food run from the
 * donor's pickup point to a fixed meal point (a shelter kitchen or a hunger spot).
 *
 * - INDIVIDUAL_PACKS: any approved volunteer can carry them (bike, scooter, on foot).
 * - BULK_VESSELS: only a team that brings a CAR or VAN, and only to a meal point that has the
 *   headcount and the utensils to serve it at once (`servesBulk`).
 *
 * No cooked time or temperature (decided 2026-12-17, to keep listing quick): the volunteer judges
 * the food at pickup, and a listing not picked up within PICKUP_WINDOW_MS is never dispatched.
 * A donor may book ahead ("ready at"): nothing is dispatched until they add the tray photo.
 */
import { isValidLatLng } from './geo.js';

export const PACKAGING = ['INDIVIDUAL_PACKS', 'BULK_VESSELS'] as const;
export type Packaging = (typeof PACKAGING)[number];

export const VEHICLE_TYPES = ['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
/** Vehicles that can carry bulk vessels safely. */
export const BULK_VEHICLES: ReadonlySet<VehicleType> = new Set(['CAR', 'VAN']);

export const MAX_PORTIONS = 500;
/** PLACEHOLDER: how long ready food waits for pickup before it is not sent. Confirm with partners. */
export const PICKUP_WINDOW_MS = 3 * 3_600_000;
/** A booking is for later today or tonight: at least 15 minutes ahead, at most 24 hours. */
export const MIN_BOOK_AHEAD_MS = 15 * 60_000;
export const MAX_BOOK_AHEAD_MS = 24 * 3_600_000;

export interface FoodDetails {
  packaging: Packaging;
  portions: number;
  /** When the food is (or will be) ready for pickup. */
  readyAt: number;
  /** readyAt + PICKUP_WINDOW_MS: never dispatched after this. */
  safeUntil: number;
  pickupName: string;
  /** The donor's own id, so they can see their listings. Never shown to volunteers. */
  donorId: string;
}

export type ListingResult =
  | { ok: true; value: Omit<FoodDetails, 'donorId'> & { lat: number; lng: number } }
  | { ok: false; reason: 'INVALID_LISTING' | 'INVALID_READY_AT' };

/**
 * Validate what a donor submits. `readyAt` is optional: absent means ready now; present books
 * the pickup ahead (15 min to 24 h from now).
 */
export function validateListing(body: Record<string, unknown>, nowMs: number): ListingResult {
  const { packaging, portions, pickupName, lat, lng, readyAt } = body;
  if (typeof packaging !== 'string' || !(PACKAGING as readonly string[]).includes(packaging)) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof portions !== 'number' || !Number.isInteger(portions) || portions < 1 || portions > MAX_PORTIONS) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof pickupName !== 'string' || !pickupName.trim() || pickupName.length > 80) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof lat !== 'number' || typeof lng !== 'number' || !isValidLatLng(lat, lng)) return { ok: false, reason: 'INVALID_LISTING' };
  if (readyAt !== undefined && (typeof readyAt !== 'number' || !Number.isFinite(readyAt) || readyAt < nowMs + MIN_BOOK_AHEAD_MS || readyAt > nowMs + MAX_BOOK_AHEAD_MS)) {
    return { ok: false, reason: 'INVALID_READY_AT' };
  }
  const ready = readyAt ?? nowMs;
  return {
    ok: true,
    value: {
      packaging: packaging as Packaging,
      portions,
      readyAt: ready,
      safeUntil: ready + PICKUP_WINDOW_MS,
      // Plain text only: shown to the assigned team as the pickup label.
      pickupName: [...pickupName.trim()].filter((ch) => ch >= ' ' && ch !== '<' && ch !== '>').join(''),
      lat,
      lng,
    },
  };
}

export const needsVehicle = (p: Packaging) => p === 'BULK_VESSELS';

/** A place's meal point item id. Its caretaker (shelterId = the place id) confirms receipt. */
export const mealPointId = (placeId: string) => `${placeId}-meals`;

/** Can this vehicle carry this packaging? Packs go on anything; bulk vessels need a car or van. */
export function canCarry(p: Packaging, vehicle: VehicleType | undefined): boolean {
  return !needsVehicle(p) || BULK_VEHICLES.has(vehicle ?? 'NONE');
}
