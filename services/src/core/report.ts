import { clampCapturedAt } from '../lib/freshness.js';
import { COARSE_PRECISION, dedupeCells, geohash, isValidLatLng, ZONE_PRECISION } from '../lib/geo.js';
import { hashToken } from '../lib/handoffCode.js';
import { log } from '../lib/log.js';
import { reporterView, type ReporterView, type TicketState } from '../lib/states.js';
import { parseTaps } from '../lib/triage.js';
import { closeTicket } from './close.js';
import { HttpError } from './errors.js';
import { alertCoordinators } from './pipeline.js';
import type { Deps, Ticket } from './ports.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
const LOCK_MS = 5_000;
const LOCK_RETRIES = 4;

export const rawKey = (reportId: string) => `raw/${reportId}.jpg`;

function requireReportId(v: unknown): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, 'INVALID_REPORT_ID');
  return v;
}

/** Presigned POST for the photo. The key is derived from the reportId so a report can only reference its own upload. */
export async function requestUpload(deps: Deps, body: Record<string, unknown>) {
  const reportId = requireReportId(body.reportId);
  const upload = await deps.images.presignUpload(rawKey(reportId), deps.config.maxUploadBytes);
  return { upload, serverNow: deps.clock.now() };
}

export type SubmitBody = Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Idempotent submit. Dedupe across the cell and its 8 neighbours; ticket creation is
 * guarded by lock items (conditional write) because GSI reads are eventually consistent.
 * The workflow starts here, on submit, not on the S3 upload event.
 */
export async function submitReport(deps: Deps, body: SubmitBody): Promise<{ reportId: string }> {
  const reportId = requireReportId(body.reportId);
  if (typeof body.statusToken !== 'string' || !TOKEN.test(body.statusToken)) throw new HttpError(400, 'INVALID_TOKEN');
  if (!isValidLatLng(body.lat, body.lng)) throw new HttpError(400, 'INVALID_LOCATION');
  const lat = body.lat as number;
  const lng = body.lng as number;
  const tokenHash = hashToken(body.statusToken);
  const now = deps.clock.now();
  const capturedAt = clampCapturedAt(typeof body.capturedAt === 'number' ? body.capturedAt : undefined, now);
  const childConcern = body.childConcern === true;
  const taps = parseTaps(body.taps);
  if (taps === null) throw new HttpError(400, 'INVALID_TAPS');

  const existing = await deps.repo.getReport(reportId);
  if (existing) {
    if (existing.statusTokenHash !== tokenHash) throw new HttpError(409, 'REPORT_EXISTS');
    // Replay: make sure the workflow actually started (start is idempotent per execution name).
    const t = await deps.repo.getTicket(existing.ticketId);
    if (t && t.status === 'received' && t.ticketId === reportId) await deps.workflow.start(t.ticketId, 0, false);
    return { reportId };
  }

  // No existence check here: the public API cannot read raw images at all (least privilege).
  // A missing photo fails at the blur step and goes to a coordinator with GPS only.

  const cells = dedupeCells(lat, lng);
  for (let attempt = 0; attempt < LOCK_RETRIES; attempt++) {
    const open = await deps.repo.findOpenTicketsInCells(cells);
    const target = open.sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)[0];

    if (target) {
      const fresh = await deps.repo.putReportIfAbsent({ reportId, ticketId: target.ticketId, statusTokenHash: tokenHash, createdAt: now });
      if (!fresh) return { reportId };
      await deps.repo.confirmDuplicate(target.ticketId, capturedAt, now, childConcern);
      // The duplicate's photo is never read by anyone: delete it now.
      await deps.images.delete(rawKey(reportId));
      if (target.status === 'stale') {
        const reopened = await deps.repo.transition({
          ticketId: target.ticketId,
          from: ['stale'],
          to: 'escalated',
          set: { queue: 'P2', escalationReason: 'STALE_RECONFIRMED' },
          event: { actorRole: 'reporter', actorPseudoId: 'reporter', reasonCode: 'STALE_RECONFIRMED' },
          nowMs: now,
        });
        if (reopened) await alertCoordinators(deps, 'P2', target.ticketId, 'STALE_RECONFIRMED');
      }
      log.info('report merged', { ticketId: target.ticketId, reportId });
      return { reportId };
    }

    const ticket: Ticket = {
      ticketId: reportId,
      status: 'received',
      version: 0,
      lat,
      lng,
      geohash7: cells[0]!,
      geohash6: geohash(lat, lng, COARSE_PRECISION),
      openZone: geohash(lat, lng, ZONE_PRECISION),
      rawImageKey: rawKey(reportId),
      baseConfidence: 'high',
      capturedAt,
      lastConfirmedAt: capturedAt,
      createdAt: now,
      updatedAt: now,
      reportCount: 1,
      priority: 0,
      reporterFlaggedChild: childConcern,
      safeguarding: childConcern,
      dispatchAttempt: 0,
      ...(taps && { taps }),
    };
    const res = await deps.repo.createTicketWithLocks(ticket, cells, LOCK_MS, {
      ticketId: reportId,
      timestamp: now,
      actorRole: 'reporter',
      actorPseudoId: 'reporter',
      fromState: 'none',
      toState: 'received',
      reasonCode: 'REPORT_SUBMITTED',
    });
    if (res.kind === 'created') {
      await deps.repo.putReportIfAbsent({ reportId, ticketId: reportId, statusTokenHash: tokenHash, createdAt: now });
      await deps.workflow.start(reportId, 0, false);
      log.info('ticket created', { ticketId: reportId });
      return { reportId };
    }
    await sleep(100 * (attempt + 1));
  }
  throw new HttpError(503, 'BUSY_RETRY');
}

/** Reporter status. Unknown id and wrong token look identical, so the API is not an oracle. */
export async function getStatus(deps: Deps, reportId: string, token: string | undefined): Promise<ReporterView> {
  if (!UUID.test(reportId) || !token) throw new HttpError(404, 'NOT_FOUND');
  const report = await deps.repo.getReport(reportId);
  if (!report || report.statusTokenHash !== hashToken(token)) throw new HttpError(404, 'NOT_FOUND');
  const ticket = await deps.repo.getTicket(report.ticketId);
  if (!ticket) throw new HttpError(404, 'NOT_FOUND');
  return reporterView(ticket.status, report.createdAt, deps.clock.now());
}

/** Before any volunteer accepts. After that a team is moving: the reporter calls 112 or the helplines instead. */
const CANCELLABLE: TicketState[] = ['received', 'triaged', 'matching', 'stale', 'escalated'];

/**
 * The reporter withdraws their own report (sent by mistake, the person has left). Only a report that is
 * the ticket's only one (never closes what others reported too), never a safeguarding case (it stays
 * with a coordinator), and only before a volunteer has accepted.
 */
export async function cancelReport(deps: Deps, reportId: string, token: string | undefined) {
  if (!UUID.test(reportId) || !token) throw new HttpError(404, 'NOT_FOUND');
  const report = await deps.repo.getReport(reportId);
  if (!report || report.statusTokenHash !== hashToken(token)) throw new HttpError(404, 'NOT_FOUND');
  const t = await deps.repo.getTicket(report.ticketId);
  if (!t) throw new HttpError(404, 'NOT_FOUND');
  if (t.safeguarding) throw new HttpError(409, 'SAFEGUARDING_NOT_CANCELLABLE');
  if (t.ticketId !== reportId || t.reportCount !== 1) throw new HttpError(409, 'OTHERS_REPORTED');
  if (!CANCELLABLE.includes(t.status) || t.team?.length || t.firstAcceptorId) throw new HttpError(409, 'NOT_CANCELLABLE');
  const closed = await closeTicket(deps, t, 'closed_by_coordinator', { actorRole: 'reporter', actorPseudoId: 'reporter', reasonCode: 'REPORTER_CANCELLED' }, {
    consumeSupply: false,
  });
  if (!closed) throw new HttpError(409, 'CONFLICT'); // it moved on meanwhile (a volunteer accepted): ask again
  return reporterView(closed.status, report.createdAt, deps.clock.now());
}
