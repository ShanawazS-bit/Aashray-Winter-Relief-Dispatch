/**
 * DEV AND TESTS ONLY: the open-source Cedar engine evaluating the same policy files that the
 * stack loads into Amazon Verified Permissions. Never bundled into a Lambda (AWS uses AVP).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { allocateRequest, supplyEntity, ticketEntity, type PolicyCandidate, type PolicyTicket, type SupplyPolicy } from '../../lib/supplyPolicy.js';

export const POLICY_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../policies');

export interface PolicyFiles {
  schema: string;
  /** Policy id (file name without .cedar) -> Cedar text. */
  policies: Record<string, string>;
}

export function loadPolicyFiles(dir = POLICY_DIR): PolicyFiles {
  const policies: Record<string, string> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.cedar')).sort()) policies[f.replace(/\.cedar$/, '')] = readFileSync(join(dir, f), 'utf8');
  return { schema: readFileSync(join(dir, 'schema.cedarschema.json'), 'utf8'), policies };
}

/** Strict validation, as the policy store does. Returns error messages (empty when valid). */
export function validatePolicies(files: PolicyFiles = loadPolicyFiles()): string[] {
  const r = cedar.validate({ schema: JSON.parse(files.schema), policies: { staticPolicies: files.policies }, validationSettings: { mode: 'strict' } });
  if (r.type === 'failure') return r.errors.map((e) => e.message);
  return [...r.validationErrors.map((e) => `${e.policyId}: ${e.error.message}`)];
}

export class LocalCedarPolicy implements SupplyPolicy {
  /** Set to make every call fail, as an unreachable policy service would. */
  fail = false;
  constructor(private files: PolicyFiles = loadPolicyFiles()) {}

  async allowed(ticket: PolicyTicket, candidates: PolicyCandidate[], nowMs: number): Promise<boolean[]> {
    if (this.fail) throw new Error('policy engine down');
    const schema = JSON.parse(this.files.schema);
    return candidates.map((c) => {
      const req = allocateRequest(ticket, c, nowMs);
      const answer = cedar.isAuthorized({
        principal: req.principal,
        action: req.action,
        resource: req.resource,
        context: req.context,
        schema,
        validateRequest: true,
        policies: { staticPolicies: this.files.policies },
        entities: [ticketEntity(ticket), supplyEntity(c.item)],
      });
      if (answer.type === 'failure') throw new Error(`cedar: ${answer.errors.map((e) => e.message).join('; ')}`);
      if (answer.response.diagnostics.errors.length > 0) return false; // an erroring policy never allows
      return answer.response.decision === 'allow';
    });
  }
}
