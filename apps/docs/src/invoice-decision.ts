import { agentRestricted } from '@openfatture/domain/access';
import type { supportModel } from '../../api/src/v1/invoice-support';

type Support = ReturnType<typeof supportModel>;
export type Scenario = Support['actions'][number];
export type Regime = keyof Support['regimes'];
export interface Selection {
  regime: Regime;
  document: string;
  role: string;
  mode: 'test' | 'live';
  scopes: string[];
  savedCustomer: boolean;
  active: boolean;
  bound: boolean;
}

/** Public explanatory decision based on a hypothetical actor and the build-time contract.
 * No document, tax ID, credential, or server request is involved. */
export function assess(regimes: Support['regimes'], action: Scenario, selection: Selection) {
  const { mode, scopes, role, document, regime, active, bound } = selection;
  const policy = action[mode];
  const required = [...policy.all_of_any_scope, ...(selection.savedCustomer && policy.extra_if_saved_customer.length
    ? [policy.extra_if_saved_customer] : [])];
  const enabled = role === 'agent' ? scopes.filter(scope => !agentRestricted(scope)) : scopes;
  const scoped = ['key', 'agent', 'employee'].includes(role);
  const missing = scoped ? required.filter(options => !options.some(s => enabled.includes(s))) : [];
  const reasons = [];
  if ((action.regime && action.regime !== regime) || !regimes[regime]?.some(code => code === document)) reasons.push('unsupported' as const);
  else if (!action.documents.includes(document)) reasons.push('differentRoute' as const);
  if (role === 'agent' && !policy.agent) reasons.push('approval' as const);
  if (role !== 'key' && role !== 'agent' && !policy.roles.some(x => x === (role === 'employee' ? 'member' : role))) {
    reasons.push('role' as const);
  }
  if (missing.length) reasons.push('missing' as const);
  if (policy.activation && !active) reasons.push('activate' as const);
  if (policy.direct_binding && !bound) reasons.push('bind' as const);
  return { allowed: !reasons.length, reasons, required, missing };
}
