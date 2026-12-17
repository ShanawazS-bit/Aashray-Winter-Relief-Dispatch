import { mealPointId } from '../lib/food.js';
import { log } from '../lib/log.js';
import { requireGroup, type Principal } from './auth.js';
import { HttpError } from './errors.js';
import type { Deps } from './ports.js';
import type { SupplyItem } from '../lib/match.js';

/** Upper bound on one count: far above any real shelter, low enough to stay one DynamoDB transaction. */
const MAX_STOCK = 990;

/** What a caretaker or coordinator sees of a stock item: no hold records, no shard rows. */
const stockView = (i: SupplyItem) => ({
  itemId: i.itemId,
  type: i.type,
  name: i.name,
  available: i.available,
  active: i.active !== false,
  lastConfirmed: i.lastConfirmed,
});

function readCount(body: Record<string, unknown>): { available: number; active: boolean } {
  const { available, active } = body;
  if (typeof available !== 'number' || !Number.isInteger(available) || available < 0 || available > MAX_STOCK) throw new HttpError(400, 'INVALID_STOCK');
  if (active !== undefined && typeof active !== 'boolean') throw new HttpError(400, 'INVALID_STOCK');
  return { available, active: active ?? true };
}

async function setStock(deps: Deps, itemId: string, body: Record<string, unknown>, actor: string) {
  const { available, active } = readCount(body);
  if (!(await deps.repo.setSupplyStock(itemId, available, active, deps.clock.now()))) throw new HttpError(404, 'NOT_FOUND');
  log.info('stock updated', { itemId, available, active, actor }); // stock counts only: no people, no places
  return stockView((await deps.repo.getSupply(itemId))!);
}

/** A caretaker's own place: its beds and its meal point, whichever exist. */
function ownItems(p: Principal | undefined) {
  const who = requireGroup(p, 'caretaker');
  if (!who.shelterId) throw new HttpError(403, 'NO_SHELTER');
  return [who.shelterId, mealPointId(who.shelterId)];
}

export async function caretakerStock(deps: Deps, p: Principal | undefined) {
  const items = await Promise.all(ownItems(p).map((id) => deps.repo.getSupply(id)));
  return items.filter((i): i is SupplyItem => i !== undefined).map(stockView);
}

/** The caretaker counts free beds (or portions the meal point can take) now; open or closed tonight. */
export async function caretakerSetStock(deps: Deps, p: Principal | undefined, body: Record<string, unknown>) {
  const mine = ownItems(p);
  if (typeof body.itemId !== 'string' || !mine.includes(body.itemId)) throw new HttpError(403, 'NOT_YOUR_PLACE');
  return setStock(deps, body.itemId, body, 'caretaker');
}

/** Coordinators correct any item, such as a blanket depot after a delivery. */
export async function coordinatorSetStock(deps: Deps, p: Principal | undefined, itemId: string, body: Record<string, unknown>) {
  requireGroup(p, 'coordinator');
  return setStock(deps, itemId, body, 'coordinator');
}
