import type { IndexName } from '../../packages/storage/src/port.js';

/**
 * The Ledger's global secondary indexes in production, in creation order (roadmap §4.5 and §8.0, ADR-0006). The Data
 * stack builds each from its definition in `packages/storage` (`LEDGER_INDEXES`), which the storage port and DynamoDB
 * Local already use. CloudFormation creates or deletes one index per table update and does not wait for it, so each
 * PR appends one name and deploys the Data stack alone (preflight `gsi-count`, `gsi-alone`); the next Data deploy
 * waits until the index is ACTIVE (deploy gate `indexes-active`, `scripts/wait-gsi-active.ts`). Never remove, rename or
 * reorder an entry: an index cannot change in place (preflight `gsi-modified`).
 */
export const LEDGER_GSIS: readonly IndexName[] = Object.freeze(['gsi1', 'gsi2']);
