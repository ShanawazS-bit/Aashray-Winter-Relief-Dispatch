import { BatchIsAuthorizedCommand, VerifiedPermissionsClient } from '@aws-sdk/client-verifiedpermissions';
import { allocateRequest, MAX_BATCH, supplyEntity, ticketEntity, type PolicyCandidate, type PolicyTicket, type SupplyPolicy } from '../../lib/supplyPolicy.js';

/**
 * Amazon Verified Permissions: the policies in services/policies/, loaded into the policy store
 * by the stack. One principal (the ticket) per batch, at most 30 requests per call. Any error
 * in a result counts as a deny; an API failure throws, and the step escalates (fail closed).
 */
export class AvpSupplyPolicy implements SupplyPolicy {
  constructor(
    private policyStoreId: string,
    private client = new VerifiedPermissionsClient({}),
  ) {}

  async allowed(ticket: PolicyTicket, candidates: PolicyCandidate[], nowMs: number): Promise<boolean[]> {
    const out: boolean[] = [];
    for (let i = 0; i < candidates.length; i += MAX_BATCH) {
      const chunk = candidates.slice(i, i + MAX_BATCH);
      const entities = [ticketEntity(ticket), ...chunk.map((c) => supplyEntity(c.item))];
      const res = await this.client.send(
        new BatchIsAuthorizedCommand({
          policyStoreId: this.policyStoreId,
          entities: { cedarJson: JSON.stringify(entities) },
          requests: chunk.map((c) => {
            const r = allocateRequest(ticket, c, nowMs);
            return {
              principal: { entityType: r.principal.type, entityId: r.principal.id },
              action: { actionType: r.action.type, actionId: r.action.id },
              resource: { entityType: r.resource.type, entityId: r.resource.id },
              context: { cedarJson: JSON.stringify(r.context) },
            };
          }),
        }),
      );
      const results = res.results ?? [];
      if (results.length !== chunk.length) throw new Error('POLICY_RESULT_MISMATCH');
      // Results come back in request order (BatchIsAuthorized docs).
      for (const r of results) out.push(r.decision === 'ALLOW' && (r.errors ?? []).length === 0);
    }
    return out;
  }
}
