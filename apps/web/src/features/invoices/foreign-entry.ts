import { foreignPurchaseInput, ForeignPurchaseError, type ForeignPurchase, type ForeignPurchaseProblem } from '@openfatture/domain/foreign-purchase';
import { todayInRome } from '@openfatture/domain/civil-date';
import { unwrap } from '@/api/v1-client';
import { canonical } from '@/lib/checksum';
import type { Commercial, Operator } from './commercial-workspace';
import { assessmentFor, inspectSource, inspectTerms, invalid, type Category, type Terms } from './foreign-model';
import type { Amount } from './money';

type Line = { description: string; amount: Amount; vat_rate: string };
export function blankLine(): Line {
  return { description: '', amount: { text: '' }, vat_rate: '' };
}
export function blank() {
  return {
    kind: '' as Category | '', name: '', tax_id: '', tax_regime: '', country: '', street: '', street_number: '', city: '', postal_code: '',
    number: '', date: '', received_on: '', sha256: '', operation_on: '', lines: [blankLine()],
  };
}
export type Fields = ReturnType<typeof blank>;
export const outside = (kind: Fields['kind']) => kind === 'services_outside_italy' || kind === 'goods_outside_italy';
export function classify(fields: Fields, kind: Fields['kind']): Fields {
  return { ...fields, kind, lines: fields.lines.map(line => ({
    ...line, vat_rate: outside(kind) || outside(fields.kind) || !kind ? '' : line.vat_rate,
  })) };
}

type ErrorCode = ForeignPurchaseProblem | 'format' | 'price' | 'original';
type Issues = Record<string, ErrorCode>;
export function validate(fields: Fields, date = todayInRome()): { errors: Issues; purchase?: ForeignPurchase } {
  const { kind, name, tax_id, tax_regime, country, street, city, number, received_on, sha256, operation_on } = fields;
  const postal_code = fields.postal_code.trim();
  const street_number = fields.street_number.trim();
  const source = foreignPurchaseInput.safeParse({
    origin: 'foreign_supplier_invoice', kind, currency: 'EUR',
    supplier: { name: name.trim(), tax_id: tax_id.trim().replace(/[a-z]/g, c => c.toUpperCase()), tax_regime, address: {
      country, street: street.trim(), city: city.trim(), ...(street_number && { street_number }), ...(postal_code && { postal_code }),
    } },
    original: { number, date: fields.date, received_on, sha256 },
    operation_on, lines: fields.lines.map(line => ({
      description: line.description.trim(), amount: line.amount.value, vat_rate: outside(kind) ? '0.00' : line.vat_rate,
    })),
  });
  const errors: Issues = {};
  if (!source.success) {
    for (const issue of source.error.issues) {
      const field = issue.path.join('.');
      errors[field] = field === 'original.sha256' ? 'original' : field.endsWith('.amount') ? 'price' : 'format';
    }
    return { errors };
  }
  try {
    assessmentFor(source.data, date);
    return { errors, purchase: source.data };
  } catch (error) {
    if (!(error instanceof ForeignPurchaseError)) throw error;
    return { errors: { [error.field]: error.code } };
  }
}

export async function preview(workspace: Commercial, owner: Operator, purchase: ForeignPurchase, signal: AbortSignal) {
  if (!workspace.rights.recordForeign) throw invalid();
  await workspace.operator(signal, owner);
  const { object, ...terms } = await unwrap(workspace.api.POST('/v1/foreign_purchases/preview', { body: { purchase }, signal }));
  if (object !== 'foreign_purchase_preview' || terms.reviewed_on !== todayInRome() || canonical(terms.purchase) !== canonical(purchase)) throw invalid();
  await inspectTerms(terms, workspace);
  return terms;
}

export async function save(workspace: Commercial, owner: Operator, purchase: ForeignPurchase, terms: Terms, signal: AbortSignal) {
  if (!workspace.rights.recordForeign || canonical(purchase) !== canonical(terms.purchase)) throw invalid();
  await inspectTerms(terms, workspace);
  await workspace.operator(signal, owner);
  const body = { purchase, review_sha256: terms.review_sha256, classification_checked: true, prior_filing_checked: true } as const;
  const row = await unwrap(workspace.api.POST('/v1/foreign_purchases', { body, signal }));
  await inspectSource(row, workspace, row.id);
  if (row.review_sha256 !== terms.review_sha256 || row.recorded.actor.type !== 'user' || row.recorded.actor.id !== owner.subject) throw invalid();
  return row;
}
