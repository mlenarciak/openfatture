import { IT_RULE_PACKS } from '../rules/IT/index.js';
import type { CivilDate } from './civil-date.js';
import { assessForeignPurchase, foreignRules } from './foreign-purchase.js';

const rules = foreignRules(IT_RULE_PACKS);
export function reviewForeignPurchase(input: unknown, asOf: CivilDate) {
  return assessForeignPurchase(input, asOf, rules);
}
