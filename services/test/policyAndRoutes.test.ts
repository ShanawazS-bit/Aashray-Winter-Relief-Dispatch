import { CalculateRouteMatrixCommand, GeoRoutesClient } from '@aws-sdk/client-geo-routes';
import { BatchIsAuthorizedCommand, VerifiedPermissionsClient } from '@aws-sdk/client-verifiedpermissions';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { AvpSupplyPolicy } from '../src/adapters/aws/avpPolicy.js';
import { LocationRouteRanker } from '../src/adapters/aws/locationRoutes.js';
import { LocalCedarPolicy, loadPolicyFiles, validatePolicies } from '../src/adapters/memory/cedarPolicy.js';
import { isEligible, quantityFor, type SupplyItem } from '../src/lib/match.js';
import { MAX_ROUTED, rankByTravel, StraightLineRouter, straightLineLeg, type RouteRanker } from '../src/lib/routes.js';
import { allocateRequest, type PolicyCandidate, type PolicyTicket } from '../src/lib/supplyPolicy.js';

const NOW = Date.UTC(2026, 11, 17, 8);
const item = (over: Partial<SupplyItem> = {}): SupplyItem => ({
  itemId: 'shelter-fake-01',
  type: 'shelter_bed',
  name: '[FAKE] Shelter',
  lat: 23.3502,
  lng: 85.3106,
  available: 4,
  lastConfirmed: NOW - 60_000,
  fakeSeed: true,
  zone: 'tuhs',
  ...over,
});
const ticket = (over: Partial<PolicyTicket> = {}): PolicyTicket => ({ ticketId: 't-1', headcount: 2, safeguarding: false, nightRun: false, ...over });
const cand = (i: SupplyItem, distanceKm = 3, headcount = 2): PolicyCandidate => ({ item: i, distanceKm, quantity: quantityFor(i.type, headcount) });

describe('Cedar policies (services/policies)', () => {
  const cedar = new LocalCedarPolicy();

  it('validate strictly against the schema, as the policy store requires', () => {
    expect(validatePolicies()).toEqual([]);
    expect(Object.keys(loadPolicyFiles().policies).sort()).toEqual([
      'allocate-in-range',
      'forbid-bulk-without-service',
      'forbid-food-over-limit',
      'forbid-safeguarding',
      'forbid-short-shelter',
      'forbid-wrong-run-type',
    ]);
  });

  it('allow in-range, in-stock, active supply', async () => {
    expect(await cedar.allowed(ticket(), [cand(item())], NOW)).toEqual([true]);
  });

  it('refuse what is too far, closed, empty, expired or too small for the group', async () => {
    const results = await cedar.allowed(
      ticket({ headcount: 3 }),
      [
        cand(item(), 12.5, 3),
        cand(item({ active: false }), 3, 3),
        cand(item({ type: 'blanket_bundle', available: 0 }), 3, 3),
        cand(item({ type: 'blanket_bundle', safeUntil: NOW }), 3, 3), // goes off now
        cand(item({ available: 2 }), 3, 3), // shelter with 2 beds for 3 people
      ],
      NOW,
    );
    expect(results).toEqual([false, false, false, false, false]);
  });

  it('never allocate anything to a safeguarding ticket', async () => {
    expect(await cedar.allowed(ticket({ safeguarding: true }), [cand(item()), cand(item({ type: 'blanket_bundle' }))], NOW)).toEqual([false, false]);
  });

  it('agree with the code checks on thousands of random cases (two gates, one answer)', async () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const cases: PolicyCandidate[] = [];
    const expected: boolean[] = [];
    for (let i = 0; i < 3000; i++) {
      const headcount = 1 + Math.floor(rnd() * 6);
      const it2 = item({
        itemId: `s${i}`,
        type: rnd() < 0.5 ? 'shelter_bed' : 'blanket_bundle',
        available: Math.floor(rnd() * 8),
        active: rnd() < 0.15 ? false : rnd() < 0.5 ? true : undefined,
        safeUntil: rnd() < 0.3 ? NOW + Math.floor((rnd() - 0.3) * 4 * 3_600_000) : undefined,
      });
      // Distances on whole metres, as Cedar receives them.
      const distanceKm = Math.round(rnd() * 16_000) / 1000;
      cases.push({ item: it2, distanceKm, quantity: quantityFor(it2.type, headcount) });
      expected.push(isEligible(it2, { lat: 0, lng: 0, headcount, distanceKm, nowMs: NOW }));
    }
    // One ticket per headcount group, since headcount lives on the principal.
    const got: boolean[] = [];
    for (const [i, c] of cases.entries()) {
      const headcount = c.item.type === 'shelter_bed' ? c.quantity : c.quantity * 2;
      got[i] = (await cedar.allowed(ticket({ headcount }), [c], NOW))[0]!;
    }
    // Food runs: packs or bulk, against beds, blankets and meal points with or without utensils.
    for (let i = 0; i < 1500; i++) {
      const portions = 1 + Math.floor(rnd() * 60);
      const food = {
        packaging: rnd() < 0.5 ? ('BULK_VESSELS' as const) : ('INDIVIDUAL_PACKS' as const),
        portions,
        safeUntil: NOW + 60_000, // the pickup window is code-only (checked before Cedar), so keep it open here
      };
      const kind = rnd();
      const it3 = item({
        itemId: `f${i}`,
        type: kind < 0.7 ? 'meal_point' : kind < 0.85 ? 'shelter_bed' : 'blanket_bundle',
        available: Math.floor(rnd() * 90),
        servesBulk: rnd() < 0.5,
        active: rnd() < 0.1 ? false : undefined,
      });
      const distanceKm = Math.round(rnd() * 16_000) / 1000;
      const c = { item: it3, distanceKm, quantity: quantityFor(it3.type, portions) };
      expected.push(isEligible(it3, { lat: 0, lng: 0, headcount: portions, distanceKm, nowMs: NOW, food }));
      got.push((await cedar.allowed(ticket({ headcount: portions, food }), [c], NOW))[0]!);
      cases.push(c);
    }
    // Reports never get a meal point.
    expect(expected.filter((e, i) => e && cases[i]!.item.type === 'meal_point' && i < 3000)).toEqual([]);
    const disagreements = expected.flatMap((e, i) => (e === got[i] ? [] : [{ i, e, g: got[i], c: cases[i] }]));
    expect(disagreements.slice(0, 3)).toEqual([]);
  });

  it('pass computed values (metres, minutes left, hours since confirmed), never coordinates', () => {
    const r = allocateRequest(ticket(), cand(item({ safeUntil: NOW + 90 * 60_000, lastConfirmed: NOW - 7 * 3_600_000 }), 3.2567), NOW);
    expect(r.context).toEqual({ distanceMeters: 3257, quantityNeeded: 2, secondsUntilUnsafe: 5400, hoursSinceConfirmed: 7 });
    expect(JSON.stringify(r)).not.toContain('23.3502');
  });
});

describe('Verified Permissions adapter', () => {
  const avp = mockClient(VerifiedPermissionsClient);
  beforeEach(() => avp.reset());

  it('sends the same Cedar JSON in batches of 30 for one ticket, and keeps result order', async () => {
    avp.on(BatchIsAuthorizedCommand).callsFake((input: { requests: unknown[] }) => ({
      results: input.requests.map((_, i) => ({ decision: i % 2 === 0 ? 'ALLOW' : 'DENY', errors: [] })),
    }));
    const policy = new AvpSupplyPolicy('PS123', new VerifiedPermissionsClient({ region: 'ap-southeast-2' }));
    const items = Array.from({ length: 35 }, (_, i) => cand(item({ itemId: `s${i}` })));
    const out = await policy.allowed(ticket(), items, NOW);
    expect(out).toHaveLength(35);
    expect(out.slice(0, 4)).toEqual([true, false, true, false]);
    const calls = avp.commandCalls(BatchIsAuthorizedCommand);
    expect(calls.map((c) => c.args[0].input.requests!.length)).toEqual([30, 5]);
    const first = calls[0]!.args[0].input;
    expect(first.policyStoreId).toBe('PS123');
    expect(new Set(first.requests!.map((r) => r.principal!.entityId))).toEqual(new Set(['t-1']));
    expect(first.requests![0]!.action).toEqual({ actionType: 'Dispatch::Action', actionId: 'allocate' });
    expect(JSON.parse((first.requests![0]!.context as { cedarJson: string }).cedarJson)).toMatchObject({ distanceMeters: 3000, quantityNeeded: 2 });
    const entities = JSON.parse((first.entities as { cedarJson: string }).cedarJson);
    expect(entities).toHaveLength(31); // the ticket plus 30 supply items
  });

  it('counts an ALLOW that carries an evaluation error as a deny', async () => {
    avp.on(BatchIsAuthorizedCommand).resolves({ results: [{ decision: 'ALLOW', errors: [{ errorDescription: 'x' }] } as never] });
    expect(await new AvpSupplyPolicy('PS1', new VerifiedPermissionsClient({ region: 'ap-southeast-2' })).allowed(ticket(), [cand(item())], NOW)).toEqual([false]);
  });

  it('throws (fail closed) on an API error or a short answer', async () => {
    const policy = new AvpSupplyPolicy('PS1', new VerifiedPermissionsClient({ region: 'ap-southeast-2' }));
    avp.on(BatchIsAuthorizedCommand).rejects(new Error('AccessDenied'));
    await expect(policy.allowed(ticket(), [cand(item())], NOW)).rejects.toThrow();
    avp.on(BatchIsAuthorizedCommand).resolves({ results: [] });
    await expect(policy.allowed(ticket(), [cand(item())], NOW)).rejects.toThrow('POLICY_RESULT_MISMATCH');
  });
});

describe('ranking by travel time', () => {
  const origin = { lat: 23.3441, lng: 85.3096 };
  const near = item({ itemId: 'near', lat: 23.3502, lng: 85.3106 });
  const far = item({ itemId: 'far', lat: 23.4302, lng: 85.4006 });
  const blanket = item({ itemId: 'blanket', type: 'blanket_bundle', lat: 23.3442, lng: 85.3096 });

  it('puts beds first, then the shortest travel time (roads can beat straight lines)', async () => {
    const router: RouteRanker = { travel: async (_o, d) => d.map((x) => ({ meters: 1, seconds: x === far ? 60 : 600 })) };
    const out = await rankByTravel(router, origin, [cand(blanket), cand(near), cand(far)]);
    expect(out.map((c) => c.item.itemId)).toEqual(['far', 'near', 'blanket']);
    expect(out[0]!.leg).toEqual({ meters: 1, seconds: 60, estimated: false });
  });

  it('falls back to the straight-line estimate when routing fails or finds no route', async () => {
    const reasons: string[] = [];
    const down = new StraightLineRouter();
    down.fail = true;
    const out = await rankByTravel(down, origin, [cand(far), cand(near)], (r) => reasons.push(r));
    expect(out.map((c) => c.item.itemId)).toEqual(['near', 'far']);
    expect(out.every((c) => c.leg.estimated)).toBe(true);
    expect(reasons).toEqual(['ROUTES_UNAVAILABLE']);

    const partial: RouteRanker = { travel: async () => [undefined, { meters: 5, seconds: 5 }] };
    const out2 = await rankByTravel(partial, origin, [cand(near), cand(far)]);
    expect(out2.find((c) => c.item.itemId === 'near')!.leg).toEqual(straightLineLeg(origin, near));
  });

  it(`routes at most ${MAX_ROUTED} candidates per match (billed per pair)`, async () => {
    const router = new StraightLineRouter();
    let asked = 0;
    const counting: RouteRanker = { travel: async (o, d) => ((asked = d.length), router.travel(o, d)) };
    const many = Array.from({ length: 25 }, (_, i) => cand(item({ itemId: `s${i}`, lat: 23.3402 + i / 1000 })));
    const out = await rankByTravel(counting, origin, many);
    expect(asked).toBe(MAX_ROUTED);
    expect(out).toHaveLength(25);
  });

  it('Amazon Location adapter: [lng, lat] positions, unbounded, car; errors become no route', async () => {
    const geo = mockClient(GeoRoutesClient);
    geo.on(CalculateRouteMatrixCommand).resolves({
      ErrorCount: 1,
      RouteMatrix: [[{ Distance: 1200, Duration: 300 }, { Distance: undefined, Duration: undefined, Error: 'NoMatch' } as never]],
      RoutingBoundary: { Unbounded: true },
    });
    const out = await new LocationRouteRanker(new GeoRoutesClient({ region: 'ap-southeast-2' })).travel(origin, [near, far]);
    expect(out).toEqual([{ meters: 1200, seconds: 300 }, undefined]);
    const input = geo.commandCalls(CalculateRouteMatrixCommand)[0]!.args[0].input;
    expect(input.Origins).toEqual([{ Position: [85.3096, 23.3441] }]);
    expect(input.Destinations![0]).toEqual({ Position: [85.3106, 23.3502] });
    expect(input).toMatchObject({ RoutingBoundary: { Unbounded: true }, TravelMode: 'Car', DepartNow: true });
    geo.restore();
  });
});

describe('eligibility: the pickup window, in code before Cedar', () => {
  it('a meal point is eligible only while the food is inside its pickup window', () => {
    const meals = item({ itemId: 'm', type: 'meal_point', available: 50, servesBulk: true });
    const ctx = (safeUntil: number) => ({ lat: 0, lng: 0, headcount: 10, distanceKm: 2, nowMs: NOW, food: { packaging: 'INDIVIDUAL_PACKS' as const, portions: 10, safeUntil } });
    expect(isEligible(meals, ctx(NOW + 1))).toBe(true);
    expect(isEligible(meals, ctx(NOW))).toBe(false); // the window closes at safeUntil exactly
    expect(isEligible(meals, ctx(NOW - 1))).toBe(false);
  });
});
