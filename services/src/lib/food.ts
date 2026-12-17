/**
 * Food rescue rules (pure). A donor lists surplus food; the listing becomes a food run from the
 * donor's pickup point to a fixed meal point (a shelter kitchen or a hunger spot).
 *
 * - INDIVIDUAL_PACKS: any approved volunteer can carry them (bike, scooter, on foot).
 * - BULK_VESSELS: only a team that brings a CAR or VAN, and only to a meal point that has the
 *   headcount and the utensils to serve it at once (`servesBulk`).
 *
 * The limits below are PLACEHOLDERS kept in config, as Source-of-Truth.md asks, until they are
 * checked against official food safety guidance. A temperature photo and a timer do not prove
 * food is safe: the volunteer still checks it at pickup.
 */
import { isValidLatLng } from './geo.js';

export const PACKAGING = ['INDIVIDUAL_PACKS', 'BULK_VESSELS'] as const;
export type Packaging = (typeof PACKAGING)[number];

export const VEHICLE_TYPES = ['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
/** Vehicles that can carry bulk vessels safely. */
export const BULK_VEHICLES: ReadonlySet<VehicleType> = new Set(['CAR', 'VAN']);

export interface FoodLimits {
  /** Longest time from cooking to dispatch. */
  maxMinutesSinceCooked: number;
  /** Hot food must be at or above this (°C). */
  hotMinC: number;
  /** Chilled food must be at or below this (°C). */
  coldMaxC: number;
}

/** PLACEHOLDERS: confirm against official food safety guidance before any real use. */
export const DEFAULT_FOOD_LIMITS: FoodLimits = { maxMinutesSinceCooked: 240, hotMinC: 60, coldMaxC: 5 };

export const MAX_PORTIONS = 500;

export interface FoodDetails {
  packaging: Packaging;
  portions: number;
  cookedAt: number;
  temperatureC: number;
  /** cookedAt + the limit: never dispatched after this. */
  safeUntil: number;
  pickupName: string;
  /** The donor's own id, so they can see their listings. Never shown to volunteers. */
  donorId: string;
}

export type ListingResult =
  | { ok: true; value: Omit<FoodDetails, 'donorId'> & { lat: number; lng: number } }
  | { ok: false; reason: 'INVALID_LISTING' | 'TOO_OLD' | 'TEMPERATURE_UNSAFE' | 'COOKED_IN_FUTURE' };

export const minutesSinceCooked = (cookedAt: number, nowMs: number) => Math.max(0, Math.floor((nowMs - cookedAt) / 60_000));

export function foodSafeUntil(cookedAt: number, limits: FoodLimits): number {
  return cookedAt + limits.maxMinutesSinceCooked * 60_000;
}

/** Temperature outside the danger zone: hot-held or chilled. */
export function temperatureSafe(c: number, limits: FoodLimits): boolean {
  return c >= limits.hotMinC || c <= limits.coldMaxC;
}

/** Validate what a donor submits. Unsafe food is refused at intake, never queued. */
export function validateListing(body: Record<string, unknown>, nowMs: number, limits: FoodLimits): ListingResult {
  const { packaging, portions, cookedAt, temperatureC, pickupName, lat, lng } = body;
  if (typeof packaging !== 'string' || !(PACKAGING as readonly string[]).includes(packaging)) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof portions !== 'number' || !Number.isInteger(portions) || portions < 1 || portions > MAX_PORTIONS) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof cookedAt !== 'number' || !Number.isFinite(cookedAt)) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof temperatureC !== 'number' || !Number.isFinite(temperatureC) || temperatureC < -30 || temperatureC > 120) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof pickupName !== 'string' || !pickupName.trim() || pickupName.length > 80) return { ok: false, reason: 'INVALID_LISTING' };
  if (typeof lat !== 'number' || typeof lng !== 'number' || !isValidLatLng(lat, lng)) return { ok: false, reason: 'INVALID_LISTING' };
  if (cookedAt > nowMs + 2 * 60_000) return { ok: false, reason: 'COOKED_IN_FUTURE' };
  if (minutesSinceCooked(cookedAt, nowMs) >= limits.maxMinutesSinceCooked) return { ok: false, reason: 'TOO_OLD' };
  if (!temperatureSafe(temperatureC, limits)) return { ok: false, reason: 'TEMPERATURE_UNSAFE' };
  return {
    ok: true,
    value: {
      packaging: packaging as Packaging,
      portions,
      cookedAt,
      temperatureC,
      safeUntil: foodSafeUntil(cookedAt, limits),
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
