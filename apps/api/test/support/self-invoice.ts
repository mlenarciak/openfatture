import type { Source } from '../../src/v1/foreign-schemas.js';

export const trials = (source: Source) => '/v1/test_helpers/self_invoices/' + source.self_invoice + '/simulations';
export const xml = (source: Source, attempt = 1) => trials(source) + '/' + attempt + '/xml';
export const scenario = (source: Source, attempt = 1, outcome = 'NS') => ({
  review_sha256: source.review_sha256, simulation_only: true, attempt, outcome,
});
