import { todayInRome } from '@openfatture/domain';
import type { TenantScope } from '../repo/index.js';
import { checksum } from './numbering-report.js';
import { handoffSchemas, type Handoff } from './preservation-schema.js';
import { inspectItem } from './preservation-store.js';
import type { PurchasePorts } from './purchases-files.js';

/** A read-only decision for a customer-operated connector. Never reserve a deposit or deliver bytes here. */
export async function inspectHandoff(ports: PurchasePorts, scope: TenantScope, id: string): Promise<Handoff> {
  const { view, head, basis, forTransfer } = await inspectItem(ports, scope, id);
  const policy = head.data.policy;
  const { company, livemode, item_token, coverage, policy_sequence } = view;
  const result = (next_action: Handoff['next_action'], transfer: Handoff['transfer'] = null) => handoffSchemas().handoff.parse({
    object: 'preservation_handoff', company, livemode, ...basis, item_token, coverage, policy_sequence,
    provider: policy?.provider ?? null, preservation_verified: false, next_action, transfer,
  });

  // Even a rejection or dispute needs human review. Changing provider does not release an earlier deposit.
  if (view.latest) return result('review_existing');
  if (!policy || !head.data.policy_matches_profile) return result('review_agreement');
  // The Agency uses SdI transit dates. Never infer that a document-date mismatch requires a second deposit.
  if (policy.provider === 'agenzia_entrate') return result('check_ade');
  if (policy.provider === 'in_house') return result('manage_in_house');
  const today = todayInRome(ports.now());
  if (!view.allowed_actions.includes('submitted') || today < policy.coverage_from ||
      (policy.coverage_through && today > policy.coverage_through) || basis.source_date > today) return result('review_coverage');
  const file = forTransfer(head.issuer, head.fingerprint);
  if (!file) return result('review_original');
  return result('prepare_external', {
    ...file, provider_reference: policy.provider_reference, agreement_sha256: policy.agreement_sha256,
    // Preserve this identity across import revisions, profile edits and agreement changes.
    deduplication_key: checksum(['preservation_handoff.v1', company, livemode, basis.direction, basis.original_sha256]),
  });
}
