/**
 * Issues of the invoice engine: errors (blocking) and warnings (advisories), each with a catalogue
 * code from `DOMAIN_ISSUES`, its IT/EN message, a JSON pointer, and the [U] register ID when the
 * issue is about an uncertain default.
 *
 * **Pointers.** `pointer` is a JSON pointer into `target`:
 * - `input` (most issues): the request as the client sent it, with the client's own line and note
 *   indices (derived lines and notes in the request count);
 * - `invoice`: the derived invoice, for advisories about derived output (`/stamp_duty/...`,
 *   `/vat_summary/0/...`, a derived line);
 * - `profile`: the company fiscal profile, for an issue the profile causes (`/ordinario/withholding`).
 *   An input issue whose fix is in the profile names it in `params.profile_pointer`.
 */
import type { BilingualText } from '../codes/code-list.js';
import { DOMAIN_ISSUES, toDomainIssue, type DomainIssueCode, type DomainIssueDefinition, type SchemaIssueLike } from '../issues.js';
import type { UncertaintyId } from './uncertainty.js';

export type IssueSeverity = 'error' | 'warning';
export type IssueTarget = 'input' | 'invoice' | 'profile';

export interface InvoiceIssue {
  readonly code: DomainIssueCode;
  readonly severity: IssueSeverity;
  /** JSON pointer into `target`. */
  readonly pointer: string;
  /** What `pointer` points into: the request (`input`), the derived invoice or the company profile. */
  readonly target: IssueTarget;
  readonly message: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly source_url?: string;
  readonly sdi_code?: string;
  /** The FatturaPA element the rule is about, where there is one (plan §3.5). */
  readonly fatturapa_path?: string;
  readonly uncertainty?: UncertaintyId;
  /** `company_banner`: shown once per company and dismissible, never as a badge on each invoice (U-01, FISC-06). */
  readonly display?: 'inline' | 'company_banner';
}

export interface InvoiceIssueExtra {
  readonly params?: Record<string, unknown>;
  readonly uncertainty?: UncertaintyId;
  readonly display?: 'inline' | 'company_banner';
  readonly target?: IssueTarget;
}

export function invoiceIssue(code: DomainIssueCode, severity: IssueSeverity, pointer: string, extra: InvoiceIssueExtra = {}): InvoiceIssue {
  const definition: DomainIssueDefinition = DOMAIN_ISSUES[code];
  const sdi = typeof extra.params?.sdi_code === 'string' ? extra.params.sdi_code : definition.sdi_code;
  // A more precise message for one `reason` (or `feature`, for `derivation.feature_pending`).
  const reason = typeof extra.params?.reason === 'string' ? extra.params.reason : typeof extra.params?.feature === 'string' ? extra.params.feature : undefined;
  return {
    code, severity, pointer, target: extra.target ?? 'input', message: (reason !== undefined ? definition.reasons?.[reason] : undefined) ?? definition.message,
    ...(extra.params ? { params: extra.params } : {}),
    ...(definition.source_url ? { source_url: definition.source_url } : {}),
    ...(sdi ? { sdi_code: sdi } : {}),
    ...(definition.fatturapa_path ? { fatturapa_path: definition.fatturapa_path } : {}),
    ...(extra.uncertainty ? { uncertainty: extra.uncertainty } : {}),
    display: extra.display ?? 'inline',
  };
}

/** A schema issue of the input, as an error (pointer into the request, or into `target` when given). */
export function schemaIssue(issue: SchemaIssueLike, target: IssueTarget = 'input'): InvoiceIssue {
  const domain = toDomainIssue(issue);
  const definition: DomainIssueDefinition = DOMAIN_ISSUES[domain.code];
  return { ...domain, severity: 'error', target, ...(definition.fatturapa_path ? { fatturapa_path: definition.fatturapa_path } : {}), display: 'inline' };
}
