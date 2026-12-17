import { DEFAULT_FOOD_LIMITS } from '../../lib/food.js';
import type { Clock, Deps } from '../../core/ports.js';
import { seedSupply, seedVolunteers } from '../../seed.js';
import { onTimer } from '../../core/dispatch.js';
import { FakeDetector, FakeListingModel, FakeTranscriber, FakeTriageModel, LocalTimers, LocalWorkflow, MemoryImageStore, MockMessenger, MockNotifier } from './local.js';
import { StraightLineRouter } from '../../lib/routes.js';
import { LocalCedarPolicy } from './cedarPolicy.js';
import { MemoryRepo } from './memoryRepo.js';

export class ManualClock implements Clock {
  constructor(public t: number) {}
  now() {
    return this.t;
  }
  advance(ms: number) {
    this.t += ms;
  }
}

export interface MemoryDeps extends Deps {
  repo: MemoryRepo;
  images: MemoryImageStore;
  detector: FakeDetector;
  triageModel: FakeTriageModel;
  workflow: LocalWorkflow;
  notifier: MockNotifier;
  policy: LocalCedarPolicy;
  routes: StraightLineRouter;
  timers: LocalTimers;
  messenger: MockMessenger;
  transcriber: FakeTranscriber;
  listingModel: FakeListingModel;
}

export function makeMemoryDeps(opts: { clock?: Clock; seed?: boolean; baseUrl?: string; acceptWaitMs?: number } = {}): MemoryDeps {
  const clock = opts.clock ?? { now: () => Date.now() };
  const repo = new MemoryRepo();
  if (opts.seed !== false) {
    for (const s of seedSupply(clock.now())) repo.supply.set(s.itemId, s);
    for (const v of seedVolunteers(clock.now())) repo.volunteers.set(v.volunteerId, v);
  }
  const workflow = new LocalWorkflow();
  const images = new MemoryImageStore(opts.baseUrl);
  const deps: MemoryDeps = {
    repo,
    images,
    detector: new FakeDetector(),
    triageModel: new FakeTriageModel(),
    workflow,
    notifier: new MockNotifier(),
    policy: new LocalCedarPolicy(),
    routes: new StraightLineRouter(),
    timers: new LocalTimers(),
    messenger: new MockMessenger(images),
    transcriber: new FakeTranscriber(),
    listingModel: new FakeListingModel(),
    clock,
    config: {
      pepper: 'dev-pepper-not-secret',
      handoffCodeDigits: 6,
      maxUploadBytes: 2 * 1024 * 1024,
      acceptWaitMs: opts.acceptWaitMs ?? 15 * 60_000,
      food: DEFAULT_FOOD_LIMITS,
    },
  };
  workflow.deps = deps;
  deps.timers.onFire = (p) => onTimer(deps, p);
  return deps;
}
