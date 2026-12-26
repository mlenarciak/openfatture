import {
  ForeignPurchaseError, reviewForeignPurchase, todayInRome,
  type ForeignPurchase, type ForeignPurchaseProblem,
} from '@openfatture/domain';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import type { Storage } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { digestOf } from './commercial.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { buyerSchema, reviewTerms } from './foreign-schemas.js';
import { schemaSelection, sha256 } from './invoice-files.js';
import { callWorker } from './worker.js';

export type Services = { storage: Storage; worker?: FatturapaWorker | undefined; now: () => Date };
export const changed = () => new ProblemError('foreign_purchase_conflict');
export const damaged = () => new ProblemError('service_unavailable');
const messages: Record<ForeignPurchaseProblem | 'example', [string, string]> = {
  unsupported_supplier: ['Check this supplier country and VAT territory separately.', 'Verifica a parte il paese e il territorio IVA del fornitore.'],
  supplier_tax_id: ['Check the foreign tax ID without a repeated EU prefix.', 'Verifica il numero fiscale estero senza ripetere il prefisso UE.'],
  supplier_address: ['Check the characters in the foreign address.', 'Controlla i caratteri dell’indirizzo estero.'],
  not_intra_eu: ['An intra-EU goods acquisition requires an EU supplier here.', 'Qui gli acquisti intracomunitari di beni richiedono un fornitore UE.'],
  receipt_before_original: ['Receipt precedes the original invoice.', 'La ricezione precede la fattura originale.'],
  future_date: ['Use dates up to today in Rome.', 'Indica date fino a oggi, secondo l’ora di Roma.'],
  date_not_covered: ['No reviewed rules cover this date.', 'Nessuna regola verificata per questa data.'],
  outside_rate: ['Use 0.00 only after confirming the purchase is outside Italian VAT territorial scope.', 'Usa 0.00 solo dopo la verifica della territorialità IVA.'],
  italian_rate: ['Select a supported Italian VAT rate for this taxable line.', 'Scegli un’aliquota IVA italiana prevista per questa riga imponibile.'],
  example: ['Check the supplier, buyer and original against the FatturaPA requirements.', 'Verifica fornitore, acquirente e originale secondo il tracciato FatturaPA.'],
};
function issue(code: keyof typeof messages, path: string, locale: Locale) {
  return new ProblemError('validation_failed', { errors: [{ code: 'foreign_purchase.' + code,
    pointer: '/purchase' + (path ? '/' + path.replaceAll('.', '/') : ''), detail: messages[code][locale === 'it' ? 1 : 0] }] });
}

export async function inspectPurchase(...args: Parameters<typeof preparePurchase>) {
  return (await preparePurchase(...args)).preview;
}

export async function preparePurchase(services: Services, ctx: CompanyAccess, input: ForeignPurchase, now: Date, locale: Locale) {
  const { scope } = ctx;
  const repo = services.storage.repository;
  const reviewed_on = todayInRome(now);
  let result;
  try { result = reviewForeignPurchase(input, reviewed_on); }
  catch (error) {
    if (error instanceof ForeignPurchaseError) throw issue(error.code, error.field, locale);
    throw error;
  }
  const record = await repo.profile(scope);
  if (!record) throw damaged();
  if (scope.mode === 'live') {
    const current = await repo.directBinding(scope);
    if (!current || current.company.version !== ctx.company.version || current.profile.version !== record.version) {
      throw new ProblemError('live_mode_not_activated');
    }
  }
  const { cockpit: _cockpit, ...buyer } = record.profile;
  const { assessment, purchase } = result;
  async function render(sequence?: number) {
    if (!assessment.document_type) throw changed();
    const { schemas, reception_date } = schemaSelection(reviewed_on, 'sandbox', 'FPR12', () => now, locale);
    const response = await callWorker(services.worker, { op: 'self_invoice_example', buyer, purchase, schemas, reception_date,
      ...(sequence !== undefined && { test_sequence: sequence }) });
    if (response.op !== 'self_invoice_example') throw damaged();
    if (!response.ok) throw issue('example', '', locale);
    const { report, xml } = response;
    const bytes = Buffer.byteLength(xml);
    if (report.file_bytes !== bytes || !xml.includes('<Causale>' + TEST_MODE_CAUSALE + '</Causale>') ||
        !xml.includes('<Numero>TEST-AF/' + (sequence ?? 0) + '</Numero>') ||
        !xml.includes('<TipoDocumento>' + assessment.document_type + '</TipoDocumento>')) throw damaged();
    if (!report.valid) throw issue('example', '', locale);
    if (report.format !== 'FPR12' || report.schemas.length !== schemas.length || report.truncated || report.issues.length ||
        !schemas.every(schema => report.schemas.some(check => check.valid && check.schema === schema))) throw damaged();
    return { xml, file: { test_marker: true as const, number: 'TEST-AF/' + (sequence ?? 0), sha256: sha256(xml), bytes, schemas } };
  }
  const example = assessment.document_type ? (await render()).file : null;
  const terms = reviewTerms.parse({
    company: scope.company, livemode: scope.mode === 'live', profile_version: record.version,
    buyer: buyerSchema.parse(buyer), reviewed_on, ...result, example,
  });
  return { preview: { object: 'foreign_purchase_preview' as const, ...terms, review_sha256: digestOf(terms) }, render };
}
