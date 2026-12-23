import type { Problem } from '@/api/v1-client';
import type { MessageKey } from '@/i18n';
import { invoiceChoices, type EditorDraft, type Invoice, type LineDraft } from './model';

export type TaxField = 'series' | 'operation' | 'document' | 'duty' | 'recharge' | 'nb1' | `${string}:${'vat' | 'nature' | 'reference'}`;
export const docLabel = (type: Invoice['document_type']): MessageKey => `srl.doc.${type}`;
export const regimeLabel = (code: string) => code === 'RF11' || code === 'RF18' ? `srl.fields.${code}` as const
  : code === 'RF19' ? 'invoices.document.rf19' : 'invoices.document.rf01';

export function acceptsNature(code: string, operation: string, customer?: string, travelEnabled = false) {
  if (operation === 'RF11') return ['N5', 'N2.2', 'N3.6', 'N1'].includes(code);
  if (operation === 'RF18') return code === 'N4';
  if (code.startsWith('N6.')) return customer === 'it_business';
  return !(code === 'N5' && travelEnabled);
}
export const needsReference = (operation: string, line: LineDraft) => !!operation || line.nature?.startsWith('N6.');
export const needsDutyDecision = (draft: EditorDraft) => draft.lines.some(line => line.nature && line.nature !== 'N5');

/** An RF01 foreign business requires a line VAT choice before a preview can succeed. An unsupported
 * RF19 operation has the same code at /customer. Only the line-level refusal calls for VAT controls. */
export function needsForeignVat(problem?: Pick<Problem, 'status' | 'errors'>) {
  return problem?.status === 422 && !!problem.errors?.some(item =>
    item.code === 'derivation.feature_pending' && /^\/lines\/\d+\/vat$/.test(item.pointer ?? ''));
}

/** Mirror the editor-visible constraints only. The API validates the full document and calculates all taxes. */
export function vatErrors(draft: EditorDraft, enabled?: readonly string[]) {
  const { operation, document, duty, nb1, recharge } = invoiceChoices(draft);
  const errors: Partial<Record<TaxField, MessageKey>> = {};
  if (operation && enabled && !enabled.includes(operation)) errors.operation = 'srl.vat.unknown';
  if (operation && !['TD01', 'TD04', 'TD05'].includes(document)) errors.document = 'srl.vat.operationError';
  if (nb1 && operation !== 'RF18') errors.nb1 = 'srl.vat.conflict';
  if (recharge === 'yes' && (nb1 || (operation === 'RF11' && duty !== 'yes'))) errors.recharge = 'srl.vat.conflict';
  for (const line of draft.lines) {
    if (operation && line.vat !== '0.00') errors[`${line.key}:vat`] = 'srl.vat.special';
    if (draft.customerType === 'foreign_business' && line.vat !== '0.00' &&
      (!line.vat || line.source.vat_source !== 'input' || (line.source.vat as { rate?: string } | undefined)?.rate !== line.vat)) errors[`${line.key}:vat`] = 'srl.vat.abroad';
    if (line.vat !== '0.00') continue;
    if (!line.nature || !acceptsNature(line.nature, operation, draft.customerType, enabled?.includes('RF11'))) errors[`${line.key}:nature`] = 'srl.vat.verify';
    if (needsReference(operation, line) && !line.reference?.trim()) errors[`${line.key}:reference`] = 'srl.vat.referenceHint';
  }
  if (operation === 'RF11') {
    const natures = new Set(draft.lines.map(line => line.nature));
    const valid = natures.has('N5') ? ['N5', 'N2.2'] : natures.has('N3.6') ? ['N3.6', 'N1'] : [];
    for (const line of draft.lines) if (line.nature && !valid.includes(line.nature)) errors[`${line.key}:nature`] = 'srl.vat.travel';
    if (needsDutyDecision(draft) && !duty) errors.duty = 'srl.vat.reviewDuty';
    if (!needsDutyDecision(draft) && duty === 'yes') errors.duty = 'srl.vat.conflict';
  } else if (duty) errors.duty = 'srl.vat.conflict';
  return errors;
}
