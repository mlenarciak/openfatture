/**
 * Issues of the invoice engine: errors (blocking) and warnings (advisories), each with a catalogue
 * code from `DOMAIN_ISSUES`, its IT/EN message, a JSON pointer, and the [U] register ID when the
 * issue is about an uncertain default.
 */
import type { BilingualText } from '../codes/code-list.js';
import { DOMAIN_ISSUES, toDomainIssue, type DomainIssueCode, type DomainIssueDefinition, type SchemaIssueLike } from '../issues.js';
import type { UncertaintyId } from './uncertainty.js';

export type IssueSeverity = 'error' | 'warning';

export interface InvoiceIssue {
  readonly code: DomainIssueCode;
  readonly severity: IssueSeverity;
  /** JSON pointer into the derived invoice (or the input, for schema errors). */
  readonly pointer: string;
  readonly message: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly source_url?: string;
  readonly sdi_code?: string;
  readonly uncertainty?: UncertaintyId;
  /** `company_banner`: shown once per company and dismissible, never as a badge on each invoice (U-01, FISC-06). */
  readonly display?: 'inline' | 'company_banner';
}

export function invoiceIssue(code: DomainIssueCode, severity: IssueSeverity, pointer: string, extra: { params?: Record<string, unknown>; uncertainty?: UncertaintyId; display?: 'inline' | 'company_banner' } = {}): InvoiceIssue {
  const definition: DomainIssueDefinition = DOMAIN_ISSUES[code];
  const sdi = typeof extra.params?.sdi_code === 'string' ? extra.params.sdi_code : definition.sdi_code;
  return {
    code, severity, pointer, message: definition.message,
    ...(extra.params ? { params: extra.params } : {}),
    ...(definition.source_url ? { source_url: definition.source_url } : {}),
    ...(sdi ? { sdi_code: sdi } : {}),
    ...(extra.uncertainty ? { uncertainty: extra.uncertainty } : {}),
    display: extra.display ?? 'inline',
  };
}

/** A schema issue of the input, as an error. */
export function schemaIssue(issue: SchemaIssueLike): InvoiceIssue {
  return { ...toDomainIssue(issue), severity: 'error', display: 'inline' };
}
