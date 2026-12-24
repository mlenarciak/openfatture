/**
 * `@openfatture/domain`: the fiscal vocabulary of OpenFatture. Pure TypeScript with no I/O.
 *
 * The legacy cents-based model is re-exported from `./legacy.js` and deprecated.
 */
export * from './legacy.js';

// Domain core (PR-03): code lists, decimal-string money, identifiers and Europe/Rome civil dates.
export * from './codes/index.js';
export * from './money.js';
export * from './identifiers.js';
export * from './civil-date.js';

// Parties, legal forms, two-tier fiscal profiles, developer presets and the sanitiser (PR-08).
export * from './issues.js';
export * from './sanitize.js';
export * from './legal-forms.js';
export * from './parties.js';
export * from './profile.js';
export * from './presets.js';

// Invoice model, totals, derivation, L3 advisories, the uncertainty register and the rule packs (PR-09).
export * from './rule-pack.js';
export * from './foreign-purchase.js';
export { reviewForeignPurchase } from './review-foreign.js';
export * from './invoice/index.js';
export * from '../rules/IT/index.js';
