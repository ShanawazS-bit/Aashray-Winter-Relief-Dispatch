import { CalculateRouteMatrixCommand, GeoRoutesClient } from '@aws-sdk/client-geo-routes';
import type { LatLng } from '../../lib/geo.js';
import type { RouteRanker } from '../../lib/routes.js';

/** With an unbounded routing boundary, a matrix may have at most 100 destinations. */
export const MAX_DESTINATIONS = 100;

/**
 * Amazon Location Service Routes (V2) CalculateRouteMatrix: one origin (the person), many
 * destinations (shelters, depots). Positions are [longitude, latitude]. Coordinates go only to
 * Amazon Location, inside AWS, and are never logged.
 */
export class LocationRouteRanker implements RouteRanker {
  constructor(private client = new GeoRoutesClient({})) {}

  async travel(origin: LatLng, destinations: LatLng[]) {
    const out: ({ meters: number; seconds: number } | undefined)[] = [];
    for (let i = 0; i < destinations.length; i += MAX_DESTINATIONS) {
      const chunk = destinations.slice(i, i + MAX_DESTINATIONS);
      const res = await this.client.send(
        new CalculateRouteMatrixCommand({
          Origins: [{ Position: [origin.lng, origin.lat] }],
          Destinations: chunk.map((d) => ({ Position: [d.lng, d.lat] })),
          RoutingBoundary: { Unbounded: true },
          TravelMode: 'Car',
          DepartNow: true,
        }),
      );
      const row = res.RouteMatrix?.[0] ?? [];
      for (let j = 0; j < chunk.length; j++) {
        const e = row[j];
        out.push(e && !e.Error && typeof e.Duration === 'number' && typeof e.Distance === 'number' ? { meters: e.Distance, seconds: e.Duration } : undefined);
      }
    }
    return out;
  }
}
