/**
 * Ticket states and the reporter-facing mapping (Source-of-Truth §5).
 * Reporters see exactly three states. pending_second_accept maps to Received,
 * because nothing is assigned until the night rule is satisfied.
 */
export const TICKET_STATES = [
  /** A donor's food booked for later: on the coordinator map, never dispatched until marked ready. */
  'booked',
  'received',
  'triaged',
  'matching',
  'stale',
  'escalated',
  'pending_second_accept',
  'assigned',
  'en_route',
  'awaiting_handoff',
  'helped',
  'declined',
  'not_found',
  'closed_by_coordinator',
] as const;

export type TicketState = (typeof TICKET_STATES)[number];

/** A team is on its way or at the handoff. */
export const ON_RUN_STATES: TicketState[] = ['assigned', 'en_route', 'awaiting_handoff'];

export const TERMINAL_STATES: ReadonlySet<TicketState> = new Set([
  'helped',
  'declined',
  'not_found',
  'closed_by_coordinator',
]);

/** States in which a ticket is still "open" for dedupe merging. */
export const ACTIVE_STATES: ReadonlySet<TicketState> = new Set([
  'received',
  'triaged',
  'matching',
  'escalated',
  'pending_second_accept',
  'assigned',
  'en_route',
  'awaiting_handoff',
]);

export type ReporterState = 'Received' | 'Assigned' | 'Resolved';

const REPORTER_MAP: Record<TicketState, ReporterState> = {
  booked: 'Received',
  received: 'Received',
  triaged: 'Received',
  matching: 'Received',
  stale: 'Received',
  escalated: 'Received',
  pending_second_accept: 'Received',
  assigned: 'Assigned',
  en_route: 'Assigned',
  awaiting_handoff: 'Assigned',
  helped: 'Resolved',
  declined: 'Resolved',
  not_found: 'Resolved',
  closed_by_coordinator: 'Resolved',
};

export function toReporterState(s: TicketState): ReporterState {
  return REPORTER_MAP[s];
}

/** How long a ticket may sit in Received before the copy changes (escalated / stale). */
export const LONG_WAIT_MS = 20 * 60_000;

export interface ReporterView {
  state: ReporterState;
  message: string;
  emergencyNumber: '112';
}

/**
 * The ONLY shape returned to reporters. No location, volunteer identity,
 * outcome detail or internal state ever leaves through this function.
 */
export function reporterView(status: TicketState, createdAtMs: number, nowMs: number): ReporterView {
  const state = toReporterState(status);
  let message: string;
  if (state === 'Received') {
    const longWait = nowMs - createdAtMs > LONG_WAIT_MS;
    message =
      (status === 'escalated' || status === 'stale') && longWait
        ? 'Still looking for help. If anyone is in danger, call 112.'
        : 'Report logged. If others nearby have already reported, your update boosts priority.';
  } else if (state === 'Assigned') {
    message = 'A volunteer team is on the way.';
  } else {
    message = 'This report has been closed. Thank you for caring.';
  }
  return { state, message, emergencyNumber: '112' };
}
