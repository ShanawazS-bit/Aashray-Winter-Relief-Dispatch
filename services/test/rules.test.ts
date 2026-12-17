import { describe, expect, it } from 'vitest';
import { clampCapturedAt, freshness } from '../src/lib/freshness.js';
import { dedupeCells, geohash } from '../src/lib/geo.js';
import { checkCode, generateCode, MAX_ATTEMPTS, newStoredCode } from '../src/lib/handoffCode.js';
import { rankSupply, type SupplyItem } from '../src/lib/match.js';
import { decideAccept, isNightInstant, isNightRun } from '../src/lib/nightRule.js';
import { reporterView, TICKET_STATES, toReporterState } from '../src/lib/states.js';
import { decideRoute, parseTaps, tapsTriage } from '../src/lib/triage.js';

/** IST is UTC+5:30. ist(22, 0) is 22:00 IST on 17 Dec 2026. */
const ist = (h: number, m = 0) => Date.UTC(2026, 11, 17, h, m) - (5 * 60 + 30) * 60_000;
const MIN = 60_000;

describe('night rule window (10 PM to 6 AM IST)', () => {
  it('classifies instants at the boundaries', () => {
    expect(isNightInstant(ist(21, 59))).toBe(false);
    expect(isNightInstant(ist(22, 0))).toBe(true);
    expect(isNightInstant(ist(2, 0))).toBe(true);
    expect(isNightInstant(ist(5, 59))).toBe(true);
    expect(isNightInstant(ist(6, 0))).toBe(false);
    expect(isNightInstant(ist(13, 0))).toBe(false);
  });

  it('treats a run that starts in daytime but ends after 10 PM as a night run', () => {
    expect(isNightRun(ist(21, 30), ist(22, 15))).toBe(true);
  });

  it('treats a run that starts before 6 AM as a night run even if it ends in daytime', () => {
    expect(isNightRun(ist(5, 45), ist(6, 30))).toBe(true);
  });

  it('allows a fully daytime run', () => {
    expect(isNightRun(ist(10, 0), ist(11, 0))).toBe(false);
  });

  it('is conservative for malformed or very long runs', () => {
    expect(isNightRun(ist(12, 0), ist(11, 0))).toBe(true);
    expect(isNightRun(ist(7, 0), ist(7, 0) + 9 * 60 * MIN)).toBe(true);
  });
});

describe('decideAccept', () => {
  const vol = (id: string, verified = true) => ({ volunteerId: id, kind: 'volunteer' as const, verified });
  const van = { volunteerId: 'van', kind: 'partner_vehicle' as const, verified: true };

  it('day: a single accept assigns', () => {
    expect(decideAccept({ night: false, current: 'matching', acceptor: vol('a') })).toEqual({ outcome: 'assigned', team: ['a'] });
  });

  it('night: no solo dispatch, first accept waits for a second', () => {
    expect(decideAccept({ night: true, current: 'matching', acceptor: vol('a') })).toEqual({ outcome: 'pending_second_accept', team: ['a'] });
  });

  it('night: second distinct volunteer assigns a team of two', () => {
    expect(decideAccept({ night: true, current: 'pending_second_accept', firstAcceptorId: 'a', acceptor: vol('b') })).toEqual({
      outcome: 'assigned',
      team: ['a', 'b'],
    });
  });

  it('night: the same volunteer cannot be both accepts', () => {
    expect(decideAccept({ night: true, current: 'pending_second_accept', firstAcceptorId: 'a', acceptor: vol('a') }).outcome).toBe('rejected');
  });

  it('night: a verified partner vehicle can go alone', () => {
    expect(decideAccept({ night: true, current: 'matching', acceptor: van })).toEqual({ outcome: 'assigned', team: ['van'] });
  });

  it('night: unverified volunteers and unverified vehicles are rejected', () => {
    expect(decideAccept({ night: true, current: 'matching', acceptor: vol('a', false) })).toMatchObject({ reason: 'NOT_VERIFIED_FOR_NIGHT' });
    expect(decideAccept({ night: true, current: 'matching', acceptor: { ...van, verified: false } })).toMatchObject({
      reason: 'NOT_VERIFIED_FOR_NIGHT',
    });
  });
});

describe('reporter states', () => {
  it('maps every internal state to exactly Received, Assigned or Resolved', () => {
    for (const s of TICKET_STATES) expect(['Received', 'Assigned', 'Resolved']).toContain(toReporterState(s));
  });

  it('maps pending_second_accept to Received, because nothing is assigned yet', () => {
    expect(toReporterState('pending_second_accept')).toBe('Received');
  });

  it('reporter view carries no location, identity or outcome detail', () => {
    for (const s of TICKET_STATES) {
      const v = reporterView(s, 0, 1);
      expect(Object.keys(v).sort()).toEqual(['emergencyNumber', 'message', 'state']);
      expect(v.emergencyNumber).toBe('112');
    }
    expect(reporterView('declined', 0, 1).message).toBe(reporterView('helped', 0, 1).message);
  });

  it('changes copy and repeats 112 when escalated for a long time', () => {
    expect(reporterView('escalated', 0, 30 * MIN).message).toContain('112');
    expect(reporterView('escalated', 0, 5 * MIN).message).not.toContain('112');
  });
});

describe('freshness decay', () => {
  it('drops one confidence level at 15 minutes and goes stale at 30', () => {
    const base = { baseConfidence: 'high' as const, lastConfirmedAtMs: 0 };
    expect(freshness({ ...base, nowMs: 14 * MIN })).toMatchObject({ confidence: 'high', stale: false });
    expect(freshness({ ...base, nowMs: 15 * MIN })).toMatchObject({ confidence: 'medium', stale: false });
    expect(freshness({ ...base, nowMs: 30 * MIN })).toMatchObject({ stale: true });
  });

  it('a confirmation resets the clock', () => {
    expect(freshness({ baseConfidence: 'high', lastConfirmedAtMs: 20 * MIN, nowMs: 31 * MIN }).stale).toBe(false);
  });

  it('clamps future capture times to server now', () => {
    expect(clampCapturedAt(10_000, 5_000)).toBe(5_000);
    expect(clampCapturedAt(undefined, 5_000)).toBe(5_000);
  });
});

describe('dedupe cells', () => {
  it('queries the cell and its 8 neighbours at precision 7', () => {
    const cells = dedupeCells(23.3441, 85.3096);
    expect(cells).toHaveLength(9);
    expect(new Set(cells).size).toBe(9);
    expect(cells.every((c) => c.length === 7)).toBe(true);
    expect(cells[0]).toBe(geohash(23.3441, 85.3096));
  });

  it('a point ~100 m away in the next cell is still covered', () => {
    const a = dedupeCells(23.3441, 85.3096);
    const b = geohash(23.3441, 85.3107);
    expect(a).toContain(b);
  });
});

describe('triage from reporter taps (no model)', () => {
  const taps = (o: Record<string, unknown> = {}) => ({ peopleCount: 2, ...o });
  const route = (o: Record<string, unknown> = {}, child = false) => decideRoute(tapsTriage(parseTaps(taps(o))!), child);

  it('validates taps at the trust boundary and cleans the landmark', () => {
    expect(parseTaps(undefined)).toBeUndefined();
    expect(parseTaps(taps({ landmark: '  bus stop <script>  near   gate ' }))).toEqual({ peopleCount: 2, elderly: false, noCover: false, wetClothes: false, unresponsive: false, landmark: 'bus stop script near gate' });
    expect(parseTaps(taps({ landmark: 'x'.repeat(500) }))!.landmark).toHaveLength(120);
    for (const bad of [null, [], 'two', { peopleCount: 0 }, { peopleCount: 21 }, { peopleCount: 1.5 }, taps({ elderly: 'yes' }), taps({ priority: 'P0' }), taps({ landmark: 5 })]) {
      expect(parseTaps(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('urgency: each of no cover, wet clothes, an elderly person adds one level, max 3', () => {
    expect(route()).toMatchObject({ kind: 'dispatch', urgency: 1, confidence: 'high', headcount: 2 });
    expect(route({ noCover: true })).toMatchObject({ urgency: 2 });
    expect(route({ wetClothes: true })).toMatchObject({ urgency: 2 });
    expect(route({ elderly: true })).toMatchObject({ urgency: 2 });
    expect(route({ noCover: true, wetClothes: true })).toMatchObject({ urgency: 3 });
    expect(route({ noCover: true, wetClothes: true, elderly: true })).toMatchObject({ urgency: 3 });
  });

  it('a child concern or a person not responding goes to a coordinator (P0), never dispatch', () => {
    expect(route({}, true)).toMatchObject({ kind: 'coordinator', queue: 'P0', reason: 'SAFEGUARDING' });
    expect(route({ unresponsive: true })).toMatchObject({ kind: 'coordinator', queue: 'P0', reason: 'POSSIBLE_MEDICAL_EMERGENCY' });
    expect(route({ unresponsive: true }, true)).toMatchObject({ reason: 'SAFEGUARDING' });
  });

  it('without taps (WhatsApp): one person, urgency 1, medium confidence', () => {
    expect(decideRoute(tapsTriage(undefined), false, false)).toEqual({ kind: 'dispatch', urgency: 1, confidence: 'medium', headcount: 1 });
  });
});

describe('handoff codes', () => {
  const pepper = 'p';
  it('generates fixed-length numeric codes', () => {
    for (let i = 0; i < 50; i++) expect(generateCode(6)).toMatch(/^\d{6}$/);
    expect(generateCode(4)).toMatch(/^\d{4}$/);
  });

  it('stores only a hash and verifies with expiry, single use and attempt limit', () => {
    const code = '123456';
    const s = newStoredCode(pepper, 't1', code, 0);
    expect(JSON.stringify(s)).not.toContain(code);
    expect(checkCode(s, pepper, 't1', code, 1)).toBe('ok');
    expect(checkCode(s, pepper, 't1', '654321', 1)).toBe('wrong');
    expect(checkCode(s, pepper, 't2', code, 1)).toBe('wrong');
    expect(checkCode(s, pepper, 't1', code, s.expiresAt + 1)).toBe('expired');
    expect(checkCode({ ...s, used: true }, pepper, 't1', code, 1)).toBe('used');
    expect(checkCode({ ...s, attempts: MAX_ATTEMPTS }, pepper, 't1', code, 1)).toBe('locked');
  });
});

describe('matching', () => {
  const item = (p: Partial<SupplyItem>): SupplyItem => ({
    itemId: 'x',
    type: 'shelter_bed',
    name: 'x',
    lat: 23.3402,
    lng: 85.3006,
    available: 5,
    lastConfirmed: 0,
    fakeSeed: true,
    zone: 'tuhs',
    ...p,
  });

  it('skips supply that is closed for the night or past its safe-until time', () => {
    const ranked = rankSupply(
      [item({ itemId: 'closed', active: false }), item({ itemId: 'expired', safeUntil: 100 }), item({ itemId: 'ok', safeUntil: 101 })],
      { lat: 23.3402, lng: 85.3006, headcount: 1 },
      100,
    );
    expect(ranked.map((r) => r.item.itemId)).toEqual(['ok']);
  });

  it('filters out empty or too-far supply, prefers beds, then nearest', () => {
    const ranked = rankSupply(
      [
        item({ itemId: 'far', lat: 29.5 }),
        item({ itemId: 'empty', available: 0 }),
        item({ itemId: 'blanket', type: 'blanket_bundle', lat: 23.3403 }),
        item({ itemId: 'bed-near', lat: 23.3412 }),
        item({ itemId: 'bed-mid', lat: 23.3802 }),
      ],
      { lat: 23.3402, lng: 85.3006, headcount: 1 },
      0,
    );
    expect(ranked.map((r) => r.item.itemId)).toEqual(['bed-near', 'bed-mid', 'blanket']);
  });

  it('skips a shelter without enough beds for the whole group', () => {
    const ranked = rankSupply([item({ itemId: 'small', available: 1 })], { lat: 23.3402, lng: 85.3006, headcount: 3 }, 0);
    expect(ranked).toHaveLength(0);
  });
});
