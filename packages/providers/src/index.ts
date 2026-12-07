/**
 * `@openfatture/providers`: the provider SPI, the transmission-attempt model, the rate budget and the send queue,
 * the environment matrix and the sandbox adapter (PR-22). A library: the core (PR-35) persists the state and runs
 * the workers; the `manual`, `aruba` and `pec` adapters arrive with PR-43, PR-27 and PR-56.
 */
export * from './contract.js';
export * from './attempts.js';
export * from './budget.js';
export * from './env-matrix.js';
export * from './sandbox/index.js';
