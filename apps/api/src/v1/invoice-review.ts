import { createHash } from 'node:crypto';
import type { Invoice } from '@openfatture/domain';
import { canonical } from './canonical.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';

/**
 * Stable across preview, creation and numbering. The resolved date matters, not how it was picked.
 * Include the profile/rule fingerprint, frozen party, VAT, stamp, routing and reference. Convert the
 * domain object to its stored JSON shape so absent properties never depend on the storage adapter.
 * This is an optimistic precondition, not an authorization grant or the hash of an XML artifact.
 */
export function reviewHash(invoice: Invoice, livemode: boolean): string {
  const { date_source: _dateSource, ...content } = invoice;
  // An editor without customers:read can review the invoice's frozen party inline. The saved ID
  // stays on the draft. Hash the resolved buyer in either case, retaining tax IDs and routing.
  const snapshot = { version: 1, livemode, document: { ...content, customer: content.customer_details, series: content.series ?? 'FV' } };
  return createHash('sha256').update(canonical(JSON.parse(JSON.stringify(snapshot)))).digest('hex');
}

export function requireReview(expected: string | undefined, document: Invoice, livemode: boolean, locale: Locale) {
  if (expected !== undefined && expected !== reviewHash(document, livemode)) {
    throw new ProblemError('validation_failed', { errors: [{
      code: 'invoice.review_changed', pointer: '/expected_review_hash',
      detail: locale === 'it' ? 'Il documento è cambiato. Controlla la nuova anteprima prima di procedere.' : 'The document has changed. Check a fresh preview before continuing.',
    }] });
  }
}
