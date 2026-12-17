import { beforeEach, describe, expect, it } from 'vitest';
import { makeMemoryDeps, ManualClock, type MemoryDeps } from '../src/adapters/memory/deps.js';
import type { Principal } from '../src/core/auth.js';
import { route } from '../src/core/router.js';
import { mealPointId } from '../src/lib/food.js';

const care = (shelterId: string): Principal => ({ userId: `care-${shelterId}`, groups: ['caretaker'], shelterId });
const COORD: Principal = { userId: 'coord-1', groups: ['coordinator'] };
const VOL: Principal = { userId: 'vol-fake-asha', groups: ['volunteer'] };

let d: MemoryDeps;
let clock: ManualClock;
const call = (method: string, path: string, body: Record<string, unknown>, p?: Principal) => route(d, { method, path, body, principal: p, headers: {} });

beforeEach(() => {
  clock = new ManualClock(Date.UTC(2026, 11, 17, 8));
  d = makeMemoryDeps({ clock });
});

describe('stock updates (NGOs keep their own counts)', () => {
  it('a caretaker sees and sets only its own beds and meal point, and the count is marked confirmed', async () => {
    const mine = (await call('GET', '/caretaker/stock', {}, care('shelter-fake-01'))).body as { itemId: string }[];
    expect(mine.map((i) => i.itemId).sort()).toEqual([mealPointId('shelter-fake-01'), 'shelter-fake-01'].sort());
    expect(JSON.stringify(mine)).not.toMatch(/lat|lng|zone/); // stock only, never a location

    clock.advance(60_000);
    const r = await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 9, active: true }, care('shelter-fake-01'));
    expect(r).toMatchObject({ status: 200, body: { itemId: 'shelter-fake-01', available: 9, active: true, lastConfirmed: d.clock.now() } });

    // Closed for the night: nothing is matched to it.
    expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 9, active: false }, care('shelter-fake-01'))).body).toMatchObject({ active: false });
    expect((await d.repo.listSupplyInZones([d.repo.supply.get('shelter-fake-01')!.zone], { dispatchableAt: d.clock.now() })).map((i) => i.itemId)).not.toContain('shelter-fake-01');
  });

  it('refuses another place, bad counts, and the wrong role', async () => {
    expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-02', available: 3 }, care('shelter-fake-01'))).body).toEqual({ error: 'NOT_YOUR_PLACE' });
    for (const available of [-1, 2.5, 991, '4', null]) {
      expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available }, care('shelter-fake-01'))).body).toEqual({ error: 'INVALID_STOCK' });
    }
    expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 3, active: 'yes' }, care('shelter-fake-01'))).body).toEqual({ error: 'INVALID_STOCK' });
    expect((await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 3 }, VOL)).status).toBe(403);
    expect((await call('POST', '/coordinator/supply/shelter-fake-01/stock', { available: 3 }, care('shelter-fake-01'))).status).toBe(403);
  });

  it('a coordinator corrects any item, such as a blanket depot; an unknown item is 404', async () => {
    expect((await call('POST', '/coordinator/supply/blankets-fake-01/stock', { available: 25 }, COORD)).body).toMatchObject({ itemId: 'blankets-fake-01', available: 25, active: true });
    expect((await call('POST', '/coordinator/supply/no-such-item/stock', { available: 1 }, COORD)).status).toBe(404);
  });

  it('a run already holding a bed keeps it: the count is free beds now', async () => {
    expect(await d.repo.holdSupply('shelter-fake-01', 'ticket-held', 1, d.clock.now() + 3_600_000)).toBe(true);
    await call('POST', '/caretaker/stock', { itemId: 'shelter-fake-01', available: 0 }, care('shelter-fake-01'));
    expect(await d.repo.consumeHold('ticket-held')).toBe(true);
  });
});
