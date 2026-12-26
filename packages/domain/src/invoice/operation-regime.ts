/**
 * Per-document activities for a company with a main RF01 profile. The profile, input and
 * effective RegimeFiscale are separate checks. No class is inferred from a series, destination,
 * free text, ledger account, customer or the name of the software that produced an import.
 */
import type { Natura } from '../codes/natura.js';
import { operationRegimes, supportsOperationRegimes, type InvoiceCriticalProfile } from '../profile.js';
import { invoiceIssue, type InvoiceIssue } from './issues.js';
import type { Invoice, InvoiceDocumentType, LineVat } from './model.js';

/** Only these document types can carry an additional operation regime. */
export const operationDocumentTypes: readonly InvoiceDocumentType[] = ['TD01', 'TD04', 'TD05'];

/** The legacy renderer can still take a minimal issuer for an ordinary document. */
export type RegimeProfile = Pick<InvoiceCriticalProfile, 'tax_regime' | 'ordinario'>
  & Partial<Pick<InvoiceCriticalProfile, 'segment' | 'legal_form' | 'activity_kind' | 'identity' | 'rea'>>;

/** Recheck both the explicit request and the derived regime when rendering and before transmission. */
export function isInvoiceRegimeAllowed(profile: RegimeProfile, invoice: Pick<Invoice, 'operation_regime'> & { readonly tax_regime: string }): boolean {
  const operation = invoice.operation_regime;
  if (operation === undefined) return (profile.tax_regime === 'RF01' || profile.tax_regime === 'RF19') && invoice.tax_regime === profile.tax_regime;
  const enabled = profile.ordinario?.additional_tax_regimes;
  return operationRegimes.includes(operation) && operation === invoice.tax_regime
    && supportsOperationRegimes(profile) && !!profile.rea && !!profile.identity?.name && 'denomination' in profile.identity.name
    && Array.isArray(enabled) && enabled.every(code => operationRegimes.includes(code))
    && new Set(enabled).size === enabled.length && enabled.includes(operation);
}

interface OperationInput extends Pick<Invoice, 'operation_regime' | 'altri_dati_gestionali'> {
  readonly lines: readonly { readonly vat?: LineVat; readonly item_code?: string }[];
  readonly overrides?: Invoice['overrides'];
}
interface OperationDecision {
  readonly errors: readonly InvoiceIssue[];
  readonly annotation?: 'N5' | 'N3.6' | 'N4';
  /** Undefined means the ordinary invoice threshold and credit-note rules apply. */
  readonly duty?: boolean;
}

/**
 * The supported RF11 line families are deliberately narrow. N5 is the margin operation
 * (AdE Circolare 1/E, 7 Feb 2017, §1). An N3.6, N2.2 or N1 classification must come from the
 * issuer together with its own legal basis. RF18 means Other. Its exempt workflow relies on
 * the issuer explicitly requesting N4. Neither RF18 nor an exemption implies NB1.
 */
export function checkOperationRegime(
  profile: RegimeProfile, input: OperationInput, documentType: InvoiceDocumentType, linePointer = (index: number) => `/lines/${index}`,
): OperationDecision {
  const operation = input.operation_regime;
  const stamp = input.overrides?.stamp_duty;
  const errors: InvoiceIssue[] = [];
  const fail = (code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>) =>
    errors.push(invoiceIssue(code, 'error', pointer, { params }));
  const decision = '/overrides/stamp_duty/applies';
  if (operation === undefined) {
    if (stamp?.applies !== undefined) fail('operation_regime.stamp_conflict', decision);
    const enabled = profile.ordinario?.additional_tax_regimes;
    if (enabled?.includes('RF11') && input.lines.some(line => line.vat?.nature === 'N5')) {
      fail('operation_regime.required', '/operation_regime', { reason: 'N5' });
    } else if (enabled?.includes('RF18') && input.altri_dati_gestionali?.some(extra => /^NB1$/i.test(extra.type))) {
      fail('operation_regime.required', '/operation_regime', { reason: 'NB1' });
    }
    return { errors };
  }
  if (!isInvoiceRegimeAllowed(profile, { operation_regime: operation, tax_regime: operation })) {
    fail('operation_regime.disabled', '/operation_regime', { operation_regime: operation });
    return { errors };
  }
  // In particular, do not treat a travel deposit as an ordinary TD02 advance. See DPR 633/1972,
  // art. 74-ter c. 7 and TU IVA art. 141 on timing. Self-billed commissions need a different flow.
  if (!operationDocumentTypes.includes(documentType)) fail('operation_regime.document_type', '/document_type', { operation_regime: operation });

  const allowed: readonly Natura[] = operation === 'RF11' ? ['N5', 'N2.2', 'N3.6', 'N1'] : ['N4'];
  const natures = new Set<Natura>();
  for (const [index, line] of input.lines.entries()) {
    const pointer = linePointer(index);
    if (line.item_code?.toUpperCase() === 'BOLLO') fail('operation_regime.stamp_line', `${pointer}/item_code`);
    const vat = line.vat;
    if (!vat || !/^0+\.00$/.test(vat.rate) || !vat.nature || !allowed.includes(vat.nature)) {
      fail('operation_regime.vat', `${pointer}/vat`, { operation_regime: operation, allowed });
      continue;
    }
    natures.add(vat.nature);
    if (!vat.legal_reference?.trim()) fail('operation_regime.reference', `${pointer}/vat/legal_reference`);
  }

  let insurance = false;
  for (const [index, extra] of (input.altri_dati_gestionali ?? []).entries()) {
    if (!/^NB[123]$/i.test(extra.type)) continue;
    if (insurance || operation !== 'RF18' || extra.type !== 'NB1') fail('operation_regime.insurance_marker', `/altri_dati_gestionali/${index}/type`);
    else insurance = true;
  }
  if (operation === 'RF18') {
    if (stamp?.applies !== undefined) fail('operation_regime.stamp_conflict', decision);
    return { errors, annotation: 'N4', ...(insurance ? { duty: false } : {}) };
  }

  // A line with N2.2 or N1 cannot by itself establish the operation. Separate the two classes
  // so a mixed import cannot silently change the tax treatment of another line.
  const margin = natures.has('N5');
  const nonTaxable = natures.has('N3.6');
  if ((!margin && !nonTaxable) || (margin && nonTaxable) || (margin && natures.has('N1')) || (nonTaxable && natures.has('N2.2'))) {
    if (natures.size > 0) fail('operation_regime.travel_lines', '/lines');
    return { errors };
  }

  // RF11 is outside AdE's automatic list B checks. Do not equate omission from the list with
  // exemption. Require an express decision when the document includes a different VAT nature.
  const marginOnly = margin && natures.size === 1;
  if (!marginOnly && stamp?.applies === undefined) fail('operation_regime.stamp_decision', decision);
  if (marginOnly && stamp?.applies) fail('operation_regime.stamp_conflict', decision);
  return { errors, annotation: margin ? 'N5' : 'N3.6', duty: stamp?.applies === true };
}
