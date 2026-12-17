import { awsDeps } from '../adapters/aws/deps.js';
import { awaitAcceptStep, blurStep, escalateStep, matchStep, sweepExpiredHolds, triageStep } from '../core/pipeline.js';

interface StepInput {
  ticketId: string;
  taskToken?: string;
  error?: { Error?: string };
}

const id = (e: StepInput) => {
  if (typeof e.ticketId !== 'string' || !/^[0-9a-f-]{36}$/.test(e.ticketId)) throw new Error('bad input');
  return e.ticketId;
};

export const blur = async (e: StepInput) => blurStep(await awsDeps(), id(e));
export const triage = async (e: StepInput) => triageStep(await awsDeps(), id(e));
export const match = async (e: StepInput) => matchStep(await awsDeps(), id(e));
export const awaitAccept = async (e: StepInput) => {
  if (!e.taskToken) throw new Error('missing token');
  await awaitAcceptStep(await awsDeps(), id(e), e.taskToken);
  return {};
};
export const escalate = async (e: StepInput) => {
  await escalateStep(await awsDeps(), id(e), e.error?.Error);
  return {};
};
export const sweep = async () => ({ released: await sweepExpiredHolds(await awsDeps()) });
