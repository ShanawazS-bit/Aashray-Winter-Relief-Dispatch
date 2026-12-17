import { randomUUID } from 'node:crypto';
import { log } from '../../lib/log.js';
import { StepError } from '../../core/errors.js';
import { awaitAcceptStep, blurStep, escalateStep, matchStep, triageStep } from '../../core/pipeline.js';
import type { Box, Deps, Detector, ImageStore, ListingModel, Messenger, Notifier, TimerPayload, Timers, Transcriber, TriageModel, Workflow } from '../../core/ports.js';

/** In-memory image store. Local "presigned" URLs point at the dev server. */
export class MemoryImageStore implements ImageStore {
  objects = new Map<string, { body: Uint8Array; contentType: string }>();
  constructor(private baseUrl = 'http://localhost:8787') {}

  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error('NoSuchKey');
    return o.body;
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    this.objects.set(key, { body, contentType });
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async exists(key: string) {
    return this.objects.has(key);
  }
  async presignUpload(key: string, maxBytes: number) {
    return { url: `${this.baseUrl}/dev-upload`, fields: { key, 'x-max-bytes': String(maxBytes) } };
  }
  async presignView(key: string) {
    return `${this.baseUrl}/dev-image/${encodeURIComponent(key)}`;
  }
}

/** Test detector: returns whatever boxes you give it, or throws. */
export class FakeDetector implements Detector {
  constructor(
    public faces: Box[] = [{ left: 0.4, top: 0.2, width: 0.2, height: 0.2 }],
    public people: Box[] = [{ left: 0.3, top: 0.1, width: 0.4, height: 0.8 }],
    public fail = false,
  ) {}
  async detect() {
    if (this.fail) throw new Error('detector down');
    return { faces: this.faces, people: this.people };
  }
}

/**
 * DEV ONLY. With no Rekognition offline, treat the central 90% of the frame as a person
 * so the blur is visibly over-applied rather than under-applied.
 */
export class DevDetector implements Detector {
  async detect() {
    return { faces: [], people: [{ left: 0.05, top: 0.05, width: 0.9, height: 0.9 }] };
  }
}

/** Test/dev model: returns canned text. */
export class FakeTriageModel implements TriageModel {
  constructor(
    public text = JSON.stringify({
      headcount: 1,
      observations: {
        appearsUnresponsive: false,
        visibleInjury: false,
        noWarmCoverings: true,
        elderlyPresent: false,
        possibleMinor: false,
        traffickingIndicators: false,
      },
      landmarks: ['DEV MODE: fake triage', 'bus stop'],
      imageUsable: true,
    }),
    public fail = false,
  ) {}
  async extract() {
    if (this.fail) throw new Error('model down');
    return this.text;
  }
}

/** Mock notifier: records pings in memory and logs only counts. Never sends a real SMS. */
/**
 * In-process timers. Nothing fires by itself: tests call runDue(clock.now()), and the dev server
 * calls it every few seconds. Same contract as the Scheduler adapter: set and clear are idempotent.
 */
export class LocalTimers implements Timers {
  pending = new Map<string, { at: number; payload: TimerPayload }>();
  onFire?: (p: TimerPayload) => Promise<void>;

  async set(name: string, atMs: number, payload: TimerPayload) {
    if (!this.pending.has(name)) this.pending.set(name, { at: atMs, payload });
  }

  async clear(name: string) {
    this.pending.delete(name);
  }

  /** Fire every timer due at or before nowMs, oldest first. Returns how many fired. */
  async runDue(nowMs: number) {
    const due = [...this.pending.entries()].filter(([, t]) => t.at <= nowMs).sort((a, b) => a[1].at - b[1].at);
    for (const [name, t] of due) {
      this.pending.delete(name);
      await this.onFire?.(t.payload);
    }
    return due.length;
  }
}

export class MockNotifier implements Notifier {
  sent: { volunteerIds: string[]; ticketId: string }[] = [];
  async notifyNewTicket(volunteerIds: string[], ticketId: string) {
    this.sent.push({ volunteerIds, ticketId });
    log.info('mock notify', { ticketId, count: volunteerIds.length });
  }
  alerts: { queue: 'P0' | 'P2'; ticketId: string; reasonCode: string }[] = [];
  /** Set to make alerting fail, to check an escalation still stands. */
  failAlerts = false;
  async alertCoordinators(queue: 'P0' | 'P2', ticketId: string, reasonCode: string) {
    if (this.failAlerts) throw new Error('alert channel down');
    this.alerts.push({ queue, ticketId, reasonCode });
    log.warn('mock coordinator alert', { queue, ticketId, reasonCode });
  }
}

/**
 * Runs the same steps as the Step Functions state machine, in process.
 * Mirrors the ASL: Blur -> Triage -> Match -> AwaitAccept(taskToken, timeout) -> Succeed,
 * with every failure and the timeout going to Escalate.
 */
export class LocalWorkflow implements Workflow {
  private waiting = new Map<string, { ticketId: string; timer: NodeJS.Timeout }>();
  deps!: Deps;
  /** Resolves when the most recent run reaches its wait state or ends: handy in tests. */
  lastRun: Promise<void> = Promise.resolve();

  async start(ticketId: string, _attempt: number, resume: boolean) {
    this.lastRun = this.run(ticketId, resume);
  }

  private async run(ticketId: string, resume: boolean) {
    const d = this.deps;
    try {
      if (!resume) {
        if ((await blurStep(d, ticketId)).next === 'stop') return;
        if ((await triageStep(d, ticketId)).next === 'stop') return;
      }
      if ((await matchStep(d, ticketId)).next === 'stop') return;
      const token = `local-${randomUUID()}`;
      await awaitAcceptStep(d, ticketId, token);
      const timer = setTimeout(() => {
        this.waiting.delete(token);
        void escalateStep(d, ticketId, 'States.Timeout');
      }, d.config.acceptWaitMs);
      timer.unref?.();
      this.waiting.set(token, { ticketId, timer });
    } catch (e) {
      await escalateStep(d, ticketId, e instanceof StepError ? e.reason : 'WORKFLOW_ERROR');
    }
  }

  async sendSuccess(taskToken: string) {
    const w = this.waiting.get(taskToken);
    if (!w) throw new Error('TaskTimedOut');
    clearTimeout(w.timer);
    this.waiting.delete(taskToken);
  }

  /** Test helper: fire a pending wait's timeout now. */
  async expireAll() {
    for (const [token, w] of [...this.waiting]) {
      clearTimeout(w.timer);
      this.waiting.delete(token);
      await escalateStep(this.deps, w.ticketId, 'States.Timeout');
    }
  }
}

/**
 * Mock WhatsApp: records replies instead of sending them, and serves test media from `media`.
 * Replies are never logged (they go to a phone number).
 */
export class MockMessenger implements Messenger {
  sent: { to: string; text: string }[] = [];
  media = new Map<string, { body: Uint8Array; mime: string }>();
  constructor(private images: ImageStore) {}

  async send(to: string, text: string) {
    this.sent.push({ to, text });
  }
  async saveMedia(mediaId: string, key: string) {
    const m = this.media.get(mediaId);
    if (!m) throw new Error('media not found');
    await this.images.put(key, m.body, m.mime);
    return m.mime;
  }
}

/** Test transcriber: returns `text` as a Transcribe-shaped result, or undefined when `fail` is set. */
export class FakeTranscriber implements Transcriber {
  text = '';
  fail = false;
  async transcribe() {
    return this.fail ? undefined : { results: { transcripts: [{ transcript: this.text }] } };
  }
}

/** Test listing model: returns `output` verbatim (so tests can feed invalid JSON too). */
export class FakeListingModel implements ListingModel {
  output = '';
  lastPickups: string[] = [];
  async extract(_t: string, pickups: string[]) {
    this.lastPickups = pickups;
    return this.output;
  }
}
