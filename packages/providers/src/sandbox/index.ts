/**
 * The sandbox adapter (plan §2.2, API-07): magic recipient codes and identifiers, the per-send `test_scenario`,
 * the sandbox clock, schema-valid receipts with deterministic identifiers, and `sandboxReference()`, the data the
 * docs (PR-60) and `GET /v1/meta/sandbox` publish.
 */
export * from './magic.js';
export * from './scenario.js';
export * from './receipts.js';
export * from './adapter.js';
export * from './reference.js';
