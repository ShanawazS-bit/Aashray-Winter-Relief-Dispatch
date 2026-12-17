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
    { itemId: 'shelter-fake-01', type: 'shelter_bed', name: '[FAKE] Morabadi Night Shelter', lat: 23.3977, lng: 85.3291, available: 6, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'shelter-fake-02', type: 'shelter_bed', name: '[FAKE] Namkum Rain Basera', lat: 23.3195, lng: 85.3583, available: 4, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'shelter-fake-03', type: 'shelter_bed', name: '[FAKE] Lalpur Winter Shelter', lat: 23.3809, lng: 85.3340, available: 2, lastConfirmed: nowMs - 8 * 60 * 60_000, fakeSeed: true },
    { itemId: 'blankets-fake-01', type: 'blanket_bundle', name: '[FAKE] Main Road Blanket Depot', lat: 23.3617, lng: 85.3173, available: 20, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'blankets-fake-02', type: 'blanket_bundle', name: '[FAKE] Tupudana Blanket Depot', lat: 23.2979, lng: 85.3439, available: 15, lastConfirmed: nowMs, fakeSeed: true },
    // Large enough to be sharded (bed slot sharding). Far north, outside central Ranchi's match radius.
    { itemId: 'shelter-fake-big', type: 'shelter_bed', name: '[FAKE] Pithoria Large Night Shelter', lat: 23.5829, lng: 85.1935, available: 60, lastConfirmed: nowMs, fakeSeed: true },
    // Jharkhand's other cities: far outside Ranchi's match radius, so each city dispatches on its own.
    { itemId: 'shelter-fake-jsr', type: 'shelter_bed', name: '[FAKE] Sakchi Night Shelter, Jamshedpur', lat: 22.8046, lng: 86.2029, available: 5, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'blankets-fake-jsr', type: 'blanket_bundle', name: '[FAKE] Bistupur Blanket Depot, Jamshedpur', lat: 22.7925, lng: 86.1842, available: 15, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'shelter-fake-dhn', type: 'shelter_bed', name: '[FAKE] Dhanbad Station Rain Basera', lat: 23.7957, lng: 86.4304, available: 5, lastConfirmed: nowMs, fakeSeed: true },
    { itemId: 'blankets-fake-dhn', type: 'blanket_bundle', name: '[FAKE] Bank More Blanket Depot, Dhanbad', lat: 23.7925, lng: 86.4148, available: 15, lastConfirmed: nowMs, fakeSeed: true },
    // Meal points for food runs: `available` is portions they can serve tonight. Only places with
    // the headcount and utensils (servesBulk) take bulk vessels; the rest take individual packs.
    { itemId: mealPointId('shelter-fake-01'), type: 'meal_point', name: '[FAKE] Morabadi Night Shelter (kitchen)', lat: 23.3977, lng: 85.3291, available: 80, lastConfirmed: nowMs, fakeSeed: true, servesBulk: true, place: 'shelter', placeId: 'shelter-fake-01' },
    { itemId: mealPointId('shelter-fake-02'), type: 'meal_point', name: '[FAKE] Namkum Rain Basera (kitchen)', lat: 23.3195, lng: 85.3583, available: 50, lastConfirmed: nowMs, fakeSeed: true, servesBulk: true, place: 'shelter', placeId: 'shelter-fake-02' },
    { itemId: mealPointId('hunger-fake-01'), type: 'meal_point', name: '[FAKE] Namkum Road hunger spot (packs only)', lat: 23.3235, lng: 85.3513, available: 40, lastConfirmed: nowMs, fakeSeed: true, servesBulk: false, place: 'hunger_spot', placeId: 'hunger-fake-01' },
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

/** Fake volunteers, on shift around central Ranchi (rough ~5 km cells, like a real phone sends). */
export function seedVolunteers(nowMs = Date.now()): Volunteer[] {
  const area = (lat: number, lng: number) => {
    const cell = geohash(lat, lng, 5);
    return { areaCell: cell, areaZone: cell.slice(0, 4), areaSeenAt: nowMs };
  };
  return [
    { volunteerId: 'vol-fake-asha', displayName: '[FAKE] Asha', approved: true, verified: true, kind: 'volunteer', vehicleType: 'SCOOTER', fakeSeed: true, ...area(23.3441, 85.3096) },
    { volunteerId: 'vol-fake-ravi', displayName: '[FAKE] Ravi', approved: true, verified: true, kind: 'volunteer', vehicleType: 'BIKE', fakeSeed: true, ...area(23.3602, 85.3206) },
    { volunteerId: 'vol-fake-van', displayName: '[FAKE] NGO Partner Van', approved: true, verified: true, kind: 'partner_vehicle', vehicleType: 'VAN', fakeSeed: true, ...area(23.3802, 85.3306) },
    { volunteerId: 'vol-fake-new', displayName: '[FAKE] New signup (unapproved)', approved: false, verified: false, kind: 'volunteer', fakeSeed: true },
    { volunteerId: 'donor-fake-1', displayName: '[FAKE] Caterer, Ratu Road', approved: true, verified: false, kind: 'donor', fakeSeed: true },
  ];
}
