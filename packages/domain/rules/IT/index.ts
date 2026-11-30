/**
 * The Italian rule packs, by invoice year (plan §3.10, ADR-0014). The active versions are what
 * `GET /v1/meta/rules` will list.
 */
import { isCivilDate, type CivilDate } from '../../src/civil-date.js';
import type { RulePack } from '../../src/rule-pack.js';
import { IT_2026 } from './2026.js';
import { IT_2027 } from './2027.js';

export { IT_2026 } from './2026.js';
export { IT_2027 } from './2027.js';
export { COEFFICIENT_GROUPS, SDI_RULE_SETS, SOURCES as RULE_SOURCES, WORDING_2026, WORDING_2027_DUAL_CITATION } from './shared.js';

export const IT_RULE_PACKS: readonly RulePack[] = Object.freeze([IT_2026, IT_2027]);

/** The pack that derives an invoice dated `date`, or `undefined` outside every pack. */
export function findRulePack(date: CivilDate): RulePack | undefined {
  if (!isCivilDate(date)) throw new RangeError(`Not a civil date: ${String(date)}`);
  return IT_RULE_PACKS.find(pack => pack.covers.from <= date && date <= pack.covers.to);
}

/** The pack that derives an invoice dated `date`. Throws `RangeError` outside every pack. */
export function rulePackFor(date: CivilDate): RulePack {
  const pack = findRulePack(date);
  if (!pack) throw new RangeError(`No rule pack covers ${date}`);
  return pack;
}
