import ngeohash from 'ngeohash';

/** Geohash precision 7 is roughly 150 m. */
export const DEDUPE_PRECISION = 7;
/** Coarse precision used after a ticket closes and for volunteer previews (~1.2 km). */
export const COARSE_PRECISION = 6;

export function geohash(lat: number, lng: number, precision = DEDUPE_PRECISION): string {
  return ngeohash.encode(lat, lng, precision);
}

/** The cell plus its 8 neighbours, so reports just across a cell edge still merge. */
export function dedupeCells(lat: number, lng: number): string[] {
  const center = geohash(lat, lng, DEDUPE_PRECISION);
  return [center, ...ngeohash.neighbors(center)];
}

export interface LatLng {
  lat: number;
  lng: number;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function isValidLatLng(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Zone precision for the geo indexes (~39 x 19.5 km). The 3x3 block of zones around a
 * point covers at least 19.5 km in every direction, which is more than MAX_MATCH_KM.
 */
export const ZONE_PRECISION = 4;
/** Volunteers send only this coarse cell (~4.9 km), never their exact position. */
export const NEAR_PRECISION = 5;
/** Cap on index partitions read for one map viewport. */
export const MAX_VIEWPORT_CELLS = 36;

const GEOHASH_RE = /^[0123456789bcdefghjkmnpqrstuvwxyz]+$/;
export const isGeohash = (s: unknown, len: number): s is string => typeof s === 'string' && s.length === len && GEOHASH_RE.test(s);

/** The zone containing a point plus its 8 neighbours. */
export function zonesAround(lat: number, lng: number): string[] {
  const z = geohash(lat, lng, ZONE_PRECISION);
  return [z, ...ngeohash.neighbors(z)];
}

/** The zone containing a geohash cell (of any precision >= ZONE_PRECISION) plus its 8 neighbours. */
export function zonesAroundCell(cell: string): string[] {
  const z = cell.slice(0, ZONE_PRECISION);
  return [z, ...ngeohash.neighbors(z)];
}

export function cellCentre(cell: string): { lat: number; lng: number } {
  const { latitude, longitude } = ngeohash.decode(cell);
  return { lat: latitude, lng: longitude };
}

export interface BBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

/** Parses "minLat,minLng,maxLat,maxLng". Returns undefined if malformed. */
export function parseBBox(s: unknown): BBox | undefined {
  if (typeof s !== 'string') return undefined;
  const n = s.split(',').map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return undefined;
  const [minLat, minLng, maxLat, maxLng] = n as [number, number, number, number];
  if (!isValidLatLng(minLat, minLng) || !isValidLatLng(maxLat, maxLng) || minLat >= maxLat || minLng >= maxLng) return undefined;
  return { minLat, minLng, maxLat, maxLng };
}

/**
 * Geohash prefixes covering a viewport: precision 5 for a city view, else precision 4.
 * Undefined when the viewport needs more than MAX_VIEWPORT_CELLS partitions (zoom in).
 */
export function viewportCells(b: BBox): string[] | undefined {
  for (const p of [NEAR_PRECISION, ZONE_PRECISION]) {
    const cells = ngeohash.bboxes(b.minLat, b.minLng, b.maxLat, b.maxLng, p);
    if (cells.length <= MAX_VIEWPORT_CELLS) return cells;
  }
  return undefined;
}

export const inBBox = (b: BBox, p: { lat: number; lng: number }) => p.lat >= b.minLat && p.lat <= b.maxLat && p.lng >= b.minLng && p.lng <= b.maxLng;
