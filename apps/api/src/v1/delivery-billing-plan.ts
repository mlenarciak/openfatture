import { DECIMAL_SCALE, decimalToUnits, lineTotal, unitsToDecimal, type CompanyFiscalProfile, type Invoice } from '@openfatture/domain';
import type { Storage } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { digestOf, type PrepareSale } from './commercial.js';
import { documentView, type PreviewInput, type Source } from './delivery-billing-schema.js';
import { asLine } from './delivery-notes-actions.js';
import type { SavedNote } from './delivery-notes-schema.js';
import { conflict, readNote, units } from './delivery-notes-store.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';

const perCent = 10n ** BigInt(DECIMAL_SCALE.unit_price + DECIMAL_SCALE.quantity - DECIMAL_SCALE.amount);

function invalid(locale: Locale, pointer: string, reason: 'rows' | 'split' | 'party'): never {
  const hint = {
    rows: { it: 'Seleziona una sola volta ogni DDT e le righe in ordine crescente, fino a 200 righe.', en: 'Select each note once and lines in ascending order, up to 200 rows.' },
    split: { it: 'Usa una quota con imponibile esatto al centesimo oppure tutto il residuo. Non lasciare un residuo di valore nullo.', en: 'Choose a part worth an exact number of cents before VAT, or take the entire remainder. Never leave a zero-value remainder.' },
    party: { it: 'Usa DDT dello stesso mese, con gli stessi soggetti e cliente salvato. Verifica le partite IVA e il regime.', en: 'Use one month, the same parties and the same saved buyer. Check both VAT numbers and the regime.' },
  };
  throw new ProblemError('validation_failed', { errors: [{ code: 'delivery_billing.' + reason, pointer, detail: hint[reason][locale] }] });
}

/** Pin the goods, buyer identity, amounts, date and DDT assignment. Routing and payment
 * corrections can be reviewed on the same draft, including after an NS. */
export function basis(invoice: Invoice) {
  const { customer, customer_tax_ids, date, date_source, document_type, type, lines, totals, vat_summary, stamp_duty, social_security,
    withholding_taxes, tax_regime, operation_regime, references, sdi_blocked, document_channel, related_document } = invoice;
  return digestOf({ customer, customer_tax_ids, date, date_source, document_type, type, lines, totals, vat_summary, stamp_duty,
    social_security, withholding_taxes, tax_regime, operation_regime, delivery_notes: references?.delivery_notes,
    sdi_blocked, document_channel, related_document });
}

export function sameIssuer(row: SavedNote, profile: CompanyFiscalProfile) {
  const { vat_number, tax_code } = row.issuer.identity;
  return profile.segment === 'societa' && ['srl', 'srls'].includes(profile.legal_form) && profile.tax_regime === 'RF01' &&
    profile.activity_kind === 'business' && profile.identity.vat_number === vat_number && profile.identity.tax_code === tax_code;
}

export async function plan(storage: Storage, access: CompanyAccess, input: PreviewInput, prepare: PrepareSale, locale: Locale) {
  const { scope } = access;
  if (new Set(input.notes.map(item => item.id)).size !== input.notes.length ||
      input.notes.reduce((n, item) => n + item.lines.length, 0) > 200) invalid(locale, '/notes', 'rows');
  const originals = await Promise.all(input.notes.map(item => readNote(storage, scope, item.id)));
  const lines: ReturnType<typeof asLine>[] = [];
  const notes: Source[] = [];
  const first = originals[0]!.details;
  let date = first.date;
  for (const [i, row] of originals.entries()) {
    const source = input.notes[i]!;
    if (row.status !== 'dispatched' || !row.number || !row.dispatch ||
        row.version !== source.version || digestOf(row) !== source.state_sha256) throw conflict();
    if (row.details.date.slice(0, 7) !== first.date.slice(0, 7) || row.details.customer !== first.customer) invalid(locale, '/notes/' + i, 'party');
    if (row.details.date > date) date = row.details.date;
    const assignments: Source['lines'] = [];
    for (const [j, { line, quantity }] of source.lines.entries()) {
      const remaining = row.quantities[line - 1]?.remaining;
      const item = row.details.lines[line - 1];
      const pointer = `/notes/${i}/lines/${j}`;
      if (!item || !remaining || (j > 0 && source.lines[j - 1]!.line >= line)) invalid(locale, pointer + '/line', 'rows');
      const available = units(remaining);
      const selected = units(quantity);
      if (selected <= 0n || selected > available) throw conflict();
      const remaining_after = unitsToDecimal(available - selected, 'quantity');
      // Allow rounding only once per source line. A split cannot manufacture an extra cent.
      if (selected < available && (selected * decimalToUnits(item.unit_price, 'unit_price') % perCent !== 0n ||
          decimalToUnits(lineTotal({ ...item, quantity: remaining_after }), 'amount') <= 0n)) invalid(locale, pointer + '/quantity', 'split');
      lines.push({ ...asLine(item), quantity });
      assignments.push({ line, quantity, invoice_line: lines.length, remaining_after });
    }
    notes.push({ id: row.id, version: row.version, state_sha256: source.state_sha256, terms_sha256: row.terms_sha256,
      dispatch_sha256: digestOf(row.dispatch), number: row.number, date: row.details.date, lines: assignments });
  }

  const references = { delivery_notes: notes.map(note => ({ number: note.number, date: note.date, lines: note.lines.map(item => item.invoice_line) })) };
  const customer = first.customer;
  const sale = await prepare(access, { document_type: 'TD24', date, customer, lines, references,
    ...(input.series && { series: input.series }), ...(input.payment && { payment: input.payment }) }, locale, true);
  const { invoice, buyerVersion } = sale;
  const buyer = invoice.customer_details;
  if (!buyerVersion || buyer.type !== 'it_business' || invoice.tax_regime !== 'RF01' || invoice.sdi_blocked || invoice.operation_regime ||
      invoice.lines.some(line => line.derived || decimalToUnits(line.amount, 'amount') <= 0n) ||
      invoice.vat_summary.some(group => group.esigibilita && group.esigibilita !== 'I') ||
      invoice.withholding_taxes.length || invoice.social_security.length || invoice.stamp_duty.applies ||
      originals.some(row => !sameIssuer(row, sale.scope.profile) || buyer.vat_number !== row.buyer.vat_number || buyer.tax_code !== row.buyer.tax_code)) {
    invalid(locale, '/notes', 'party');
  }
  const livemode = scope.mode === 'live';
  const document = documentView(invoice, livemode);
  const facts = { reference: input.reference, company: scope.company, livemode, customer, notes, date,
    document_total: invoice.totals.document_total, customer_version: buyerVersion, profile_version: sale.scope.profileVersion,
    draft_review_hash: document.review_hash };
  const projected = { object: 'delivery_billing_preview' as const, ...facts, review_sha256: digestOf(facts), document };
  return { originals, sale, facts, projected };
}
