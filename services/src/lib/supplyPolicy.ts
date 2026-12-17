/**
 * The Cedar request for "may this ticket be allocated this supply item?". Pure: both the local
 * Cedar engine (dev, tests) and Amazon Verified Permissions get exactly this JSON, so the
 * policies in services/policies/ decide the same way everywhere.
 *
 * Cedar never sees coordinators, people or locations: only counts, flags and values computed
 * here (distance, time left), as claude.md asks.
 */
import { minutesSinceCooked, type Packaging } from './food.js';
import type { SupplyItem } from './match.js';

export const NAMESPACE = 'Dispatch';
export const TICKET_TYPE = `${NAMESPACE}::Ticket`;
export const SUPPLY_TYPE = `${NAMESPACE}::Supply`;
export const ACTION_TYPE = `${NAMESPACE}::Action`;
export const ALLOCATE = 'allocate';
/** Verified Permissions takes at most 30 requests per BatchIsAuthorized call. */
export const MAX_BATCH = 30;
/** Stand-in for "never goes off" (Cedar Longs are 64-bit; this is ~31 years). */
const NEVER_UNSAFE_SECONDS = 1_000_000_000;

export interface PolicyTicket {
  ticketId: string;
  headcount: number;
  safeguarding: boolean;
  nightRun: boolean;
  /** Food run only. The time limit comes from config and goes to Cedar as context. */
  food?: { packaging: Packaging; cookedAt: number; maxMinutesSinceCooked: number };
}

export interface PolicyCandidate {
  item: SupplyItem;
  distanceKm: number;
  quantity: number;
}

export interface CedarEntity {
  uid: { type: string; id: string };
  attrs: Record<string, string | number | boolean>;
  parents: { type: string; id: string }[];
}

export interface CedarRequest {
  principal: { type: string; id: string };
  action: { type: string; id: string };
  resource: { type: string; id: string };
  context: Record<string, number>;
}

export function ticketEntity(t: PolicyTicket): CedarEntity {
  return {
    uid: { type: TICKET_TYPE, id: t.ticketId },
    attrs: {
      headcount: Math.max(1, Math.trunc(t.headcount)),
      safeguarding: t.safeguarding,
      nightRun: t.nightRun,
      runType: t.food ? 'food' : 'report',
      packaging: t.food?.packaging ?? 'NONE',
    },
    parents: [],
  };
}

export function supplyEntity(s: SupplyItem): CedarEntity {
  return {
    uid: { type: SUPPLY_TYPE, id: s.itemId },
    attrs: {
      kind: s.type,
      available: Math.trunc(s.available),
      active: s.active !== false,
      fakeSeed: s.fakeSeed === true,
      servesBulk: s.servesBulk === true,
    },
    parents: [],
  };
}

export function allocateRequest(t: PolicyTicket, c: PolicyCandidate, nowMs: number): CedarRequest {
  return {
    principal: { type: TICKET_TYPE, id: t.ticketId },
    action: { type: ACTION_TYPE, id: ALLOCATE },
    resource: { type: SUPPLY_TYPE, id: c.item.itemId },
    context: {
      distanceMeters: Math.round(c.distanceKm * 1000),
      quantityNeeded: c.quantity,
      // Whole seconds, rounded up, so "any time left" means the same here as in the code rules.
      secondsUntilUnsafe: c.item.safeUntil === undefined ? NEVER_UNSAFE_SECONDS : Math.ceil((c.item.safeUntil - nowMs) / 1000),
      hoursSinceConfirmed: Math.max(0, Math.floor((nowMs - c.item.lastConfirmed) / 3_600_000)),
      // Computed in code (claude.md): Cedar compares, never does date arithmetic. Reports pass 0.
      minutesSinceCooked: t.food ? minutesSinceCooked(t.food.cookedAt, nowMs) : 0,
      maxFoodMinutes: t.food?.maxMinutesSinceCooked ?? NEVER_UNSAFE_SECONDS,
    },
  };
}

/** Port: one decision per candidate, in order. Throws if no decision can be made (fail closed). */
export interface SupplyPolicy {
  allowed(ticket: PolicyTicket, candidates: PolicyCandidate[], nowMs: number): Promise<boolean[]>;
}
