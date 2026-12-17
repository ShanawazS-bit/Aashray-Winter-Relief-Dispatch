import ngeohash from 'ngeohash';
import { useCallback, useEffect, useState } from 'react';

/** ~4.9 km cell. The server only ever gets this, never the volunteer's exact position. */
export const NEAR_PRECISION = 5;

export const toNearCell = (lat: number, lng: number) => ngeohash.encode(lat, lng, NEAR_PRECISION);

/** Explicit alias for `GET /volunteer/tickets?near=` geohash-5 encoding. */
export const encodeGeohash5 = (lat: number, lng: number): string => ngeohash.encode(lat, lng, NEAR_PRECISION);

/** Map viewport as the API expects it: "minLat,minLng,maxLat,maxLng", rounded to ~100 m. */
export interface BBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}
export const bboxParam = (b: BBox) => [b.minLat, b.minLng, b.maxLat, b.maxLng].map((n) => n.toFixed(3)).join(',');

/** Clamp viewport bbox so ngeohash precision-4 coverage never exceeds 36 cells (avoids 400 VIEWPORT_TOO_LARGE). */
export function clampBBox(b: BBox): BBox {
  if (ngeohash.bboxes(b.minLat, b.minLng, b.maxLat, b.maxLng, 4).length <= 36) return b;
  const cLat = (b.minLat + b.maxLat) / 2;
  const cLng = (b.minLng + b.maxLng) / 2;
  let halfLat = Math.min((b.maxLat - b.minLat) / 2, 0.75);
  let halfLng = Math.min((b.maxLng - b.minLng) / 2, 0.9);
  for (let i = 0; i < 6; i++) {
    const candidate: BBox = {
      minLat: Math.max(-89, cLat - halfLat),
      maxLat: Math.min(89, cLat + halfLat),
      minLng: Math.max(-179, cLng - halfLng),
      maxLng: Math.min(179, cLng + halfLng),
    };
    if (ngeohash.bboxes(candidate.minLat, candidate.minLng, candidate.maxLat, candidate.maxLng, 4).length <= 36) {
      return candidate;
    }
    halfLat *= 0.7;
    halfLng *= 0.7;
  }
  return { minLat: cLat - 0.25, maxLat: cLat + 0.25, minLng: cLng - 0.25, maxLng: cLng + 0.25 };
}

/** Default coordinator viewport: Ranchi, where most of the fake seed data is (pan to Jamshedpur or Dhanbad). */
export const RANCHI_BBOX: BBox = { minLat: 23.13, minLng: 84.94, maxLat: 23.61, maxLng: 85.45 };
export const DEMO_NEAR = toNearCell(23.3441, 85.3096);

export const LOCATION_DENIED = 'Allow location to see requests near you. Only your rough area (about 5 km) is sent.';
export const NO_GEOLOCATION = 'This browser cannot share location.';

type Geo = Pick<Geolocation, 'getCurrentPosition'>;

/**
 * Ask for the position once and report only the coarse cell. The exact fix never leaves this
 * function: it is not returned, stored or sent.
 */
export function locateOnce(geo: Geo | undefined, onCell: (cell: string) => void, onError: (msg: string) => void) {
  if (!geo) return onError(NO_GEOLOCATION);
  geo.getCurrentPosition(
    (p) => onCell(toNearCell(p.coords.latitude, p.coords.longitude)),
    () => onError(LOCATION_DENIED),
    { enableHighAccuracy: false, maximumAge: 5 * 60_000, timeout: 15_000 },
  );
}

/**
 * The volunteer's coarse cell from the browser's location, refreshed every 5 minutes.
 * Kept in memory only: not stored on the phone or the server.
 */
export function useNearCell() {
  const [near, setNear] = useState<string | null>(null);
  const [error, setError] = useState('');
  const locate = useCallback(() => {
    locateOnce(
      'geolocation' in navigator ? navigator.geolocation : undefined,
      (cell) => {
        setNear(cell);
        setError('');
      },
      setError,
    );
  }, []);
  useEffect(() => {
    locate();
    const t = setInterval(locate, 5 * 60_000);
    return () => clearInterval(t);
  }, [locate]);
  return { near, error, locate, setNear };
}
