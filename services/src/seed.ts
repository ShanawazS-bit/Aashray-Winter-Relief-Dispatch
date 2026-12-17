import type { Volunteer } from './core/ports.js';
import { geohash, ZONE_PRECISION } from './lib/geo.js';
import type { SupplyItem } from './lib/match.js';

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
  ];
  return items.map((i) => ({ ...i, zone: geohash(i.lat, i.lng, ZONE_PRECISION) }));
}

export function seedVolunteers(): Volunteer[] {
  return [
    { volunteerId: 'vol-fake-asha', displayName: '[FAKE] Asha', approved: true, verified: true, kind: 'volunteer', fakeSeed: true },
    { volunteerId: 'vol-fake-ravi', displayName: '[FAKE] Ravi', approved: true, verified: true, kind: 'volunteer', fakeSeed: true },
    { volunteerId: 'vol-fake-van', displayName: '[FAKE] NGO Partner Van', approved: true, verified: true, kind: 'partner_vehicle', fakeSeed: true },
    { volunteerId: 'vol-fake-new', displayName: '[FAKE] New signup (unapproved)', approved: false, verified: false, kind: 'volunteer', fakeSeed: true },
  ];
}
