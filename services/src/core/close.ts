import ngeohash from 'ngeohash';
import { log } from '../lib/log.js';
import type { TicketState } from '../lib/states.js';
import type { Deps, Ticket, TicketEvent } from './ports.js';

/** Fields that must not survive a terminal state. */
const SCRUB: (keyof Ticket)[] = ['taskToken', 'handoff', 'rawImageKey', 'blurredImageKey', 'dropoffPhotoKey', 'firstAcceptorId', 'teamPosition'];

/**
 * Move a ticket to a terminal state, atomically truncating GPS to the geohash-6 centre
 * (~1.2 km), releasing the team, then deleting every image and settling the supply hold.
 */
export async function closeTicket(
  deps: Deps,
  t: Ticket,
  to: Extract<TicketState, 'helped' | 'declined' | 'not_found' | 'closed_by_coordinator'>,
  event: Omit<TicketEvent, 'ticketId' | 'fromState' | 'toState' | 'timestamp'>,
  opts: { consumeSupply: boolean; closeReason?: string },
): Promise<Ticket | undefined> {
  const centre = ngeohash.decode(t.geohash6);
  const updated = await deps.repo.transition({
    ticketId: t.ticketId,
    from: [t.status],
    expectedVersion: t.version,
    to,
    set: { lat: centre.latitude, lng: centre.longitude, closeReason: opts.closeReason ?? event.reasonCode },
    remove: SCRUB,
    releaseVolunteers: [...new Set([...(t.team ?? []), ...(t.firstAcceptorId ? [t.firstAcceptorId] : [])])],
    event,
    nowMs: deps.clock.now(),
  });
  if (!updated) return undefined;

  for (const key of [t.rawImageKey, t.blurredImageKey, t.dropoffPhotoKey]) {
    if (key) await deps.images.delete(key).catch(() => log.error('image delete failed', { ticketId: t.ticketId }));
  }
  if (opts.consumeSupply) await deps.repo.consumeHold(t.ticketId);
  else await deps.repo.releaseHold(t.ticketId);
  log.info('ticket closed', { ticketId: t.ticketId, to });
  return updated;
}
