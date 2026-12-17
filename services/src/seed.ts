import type { Volunteer } from './core/ports.js';
import { geohash, ZONE_PRECISION } from './lib/geo.js';
import type { SupplyItem } from './lib/match.js';
import { mealPointId } from './lib/food.js';
import { shardCountFor, shardKey, splitIntoShards } from './lib/shards.js';

/**
 * ALL OF THIS IS FAKE SEED DATA. No real shelter, volunteer or supply is represented.
 * Names are prefixed [FAKE] so nobody mistakes them for real places.
 */
export function seedSupply(nowMs: number): SupplyItem[] {
  const items: Omit<SupplyItem, 'zone'>[] = [
    { itemId: 'shelter-fake-01', type: 'shelter_bed', name: '[FAKE] Kashmere Gate Night Shelter', lat: 28.6675, lng: 77.2285, available: 6, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'shelter-fake-02', type: 'shelter_bed', name: '[FAKE] Sarai Kale Khan Rain Basera', lat: 28.5893, lng: 77.2577, available: 4, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'shelter-fake-03', type: 'shelter_bed', name: '[FAKE] Jama Masjid Winter Shelter', lat: 28.6507, lng: 77.2334, available: 2, lastConfirmed: nowMs - 8 * 60 * 60_000, fakeSeed: true },
    { itemId: 'blankets-fake-01', type: 'blanket_bundle', name: '[FAKE] Connaught Place Blanket Depot', lat: 28.6315, lng: 77.2167, available: 20, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'blankets-fake-02', type: 'blanket_bundle', name: '[FAKE] Lajpat Nagar Blanket Depot', lat: 28.5677, lng: 77.2433, available: 15, lastConfirmed: nowMs, fakeSeed: true },
    // Large enough to be sharded (bed slot sharding). Far north, outside central Delhi's match radius.
    { itemId: 'shelter-fake-big', type: 'shelter_bed', name: '[FAKE] Narela Large Night Shelter', lat: 28.8527, lng: 77.0929, available: 60, lastConfirmed: nowMs, fakeSeed: true },
    // Meal points for food runs: `available` is portions they can serve tonight. Only places with
    // the headcount and utensils (servesBulk) take bulk vessels; the rest take individual packs.
    { itemId: mealPointId('shelter-fake-01'), type: 'meal_point', name: '[FAKE] Kashmere Gate Night Shelter (kitchen)', lat: 28.6675, lng: 77.2285, available: 80, lastConfirmed: nowMs, fakeSeed: true, servesBulk: true, place: 'shelter', placeId: 'shelter-fake-01' },
    { itemId: mealPointId('shelter-fake-02'), type: 'meal_point', name: '[FAKE] Sarai Kale Khan Rain Basera (kitchen)', lat: 28.5893, lng: 77.2577, available: 50, lastConfirmed: nowMs, fakeSeed: true, servesBulk: true, place: 'shelter', placeId: 'shelter-fake-02' },
    { itemId: mealPointId('hunger-fake-01'), type: 'meal_point', name: '[FAKE] Nizamuddin hunger spot (packs only)', lat: 28.5933, lng: 77.2507, available: 40, lastConfirmed: nowMs, fakeSeed: true, servesBulk: false, place: 'hunger_spot', placeId: 'hunger-fake-01' },
  ];
  return items.map((i) => {
    const shards = i.type === 'shelter_bed' ? shardCountFor(i.available) : 0;
    return { ...i, zone: geohash(i.lat, i.lng, ZONE_PRECISION), ...(shards > 0 && { shards }) };
  });
}

/**
 * DynamoDB rows for the supply seed: a sharded shelter's parent row carries no stock
 * (available 0, counted from its shards on read), and each shard row has its share.
 */
export function seedSupplyRows(nowMs: number): Record<string, unknown>[] {
  return seedSupply(nowMs).flatMap((item) => {
    if (!item.shards) return [{ pk: item.itemId, ...item }];
    const counts = splitIntoShards(item.available, item.shards);
    return [
      { pk: item.itemId, ...item, available: 0 },
      ...counts.map((available, k) => ({ pk: shardKey(item.itemId, k), itemId: item.itemId, shard: k, available, fakeSeed: true })),
    ];
  });
}

/** Fake volunteers, on shift around central Delhi (rough ~5 km cells, like a real phone sends). */
export function seedVolunteers(nowMs = Date.now()): Volunteer[] {
  const area = (lat: number, lng: number) => {
    const cell = geohash(lat, lng, 5);
    return { areaCell: cell, areaZone: cell.slice(0, 4), areaSeenAt: nowMs };
  };
  return [
    { volunteerId: 'vol-fake-asha', displayName: '[FAKE] Asha', approved: true, verified: true, kind: 'volunteer', vehicleType: 'SCOOTER', fakeSeed: true, ...area(28.6139, 77.209) },
    { volunteerId: 'vol-fake-ravi', displayName: '[FAKE] Ravi', approved: true, verified: true, kind: 'volunteer', vehicleType: 'BIKE', fakeSeed: true, ...area(28.63, 77.22) },
    { volunteerId: 'vol-fake-van', displayName: '[FAKE] NGO Partner Van', approved: true, verified: true, kind: 'partner_vehicle', vehicleType: 'VAN', fakeSeed: true, ...area(28.65, 77.23) },
    { volunteerId: 'vol-fake-new', displayName: '[FAKE] New signup (unapproved)', approved: false, verified: false, kind: 'volunteer', fakeSeed: true },
    { volunteerId: 'donor-fake-1', displayName: '[FAKE] Caterer, Karol Bagh', approved: true, verified: false, kind: 'donor', fakeSeed: true },
  ];
}
