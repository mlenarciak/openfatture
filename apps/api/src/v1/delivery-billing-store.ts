import { unitsToDecimal, type CompanyFiscalProfile } from '@openfatture/domain';
import { when, type Item } from '@openfatture/storage';
import {
  documentOf, keys, stampOf, UnitOfWorkConflict, type InvoiceRecord, type Storage, type TenantScope, type UnitOfWork,
} from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { author, digestOf, type PrepareSale } from './commercial.js';
import { ulid } from './context.js';
import { basis, plan, sameIssuer } from './delivery-billing-plan.js';
import { billing, billingId, stored, type BillingInput, type Source, type Stored } from './delivery-billing-schema.js';
import type { SavedNote } from './delivery-notes-schema.js';
import { conflict, damaged, readNote, units, writeNote } from './delivery-notes-store.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';

function writeBilling(unit: UnitOfWork, scope: TenantScope, value: Stored) {
  const row = stored.parse(value);
  const item = { ...keys.entity(scope, 'DBI', row.id), tenant: stampOf(scope), ...row, record_sha256: digestOf(row) };
  unit.put(item as Item, { when: row.version === 1 ? when.itemAbsent : when.eq('version', 1), label: 'version' });
}
export async function readBilling(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'DBI', id);
  if (!raw) throw new ProblemError('resource_not_found');
  const row = stored.parse(raw);
  const { id: _id, object: _object, invoice: _invoice, status, release, version, actor: _actor, created: _created,
    request_sha256: _request, basis_sha256: _basis, review_sha256, ...facts } = row;
  if (row.id !== id || row.company !== scope.company || row.livemode !== (scope.mode === 'live') ||
      digestOf(row) !== raw.record_sha256 || review_sha256 !== digestOf(facts) ||
      !row.notes.length || row.notes.length > 20 || new Set(row.notes.map(note => note.id)).size !== row.notes.length ||
      version !== (release ? 2 : 1) || status !== (release ? 'released' : 'committed')) throw damaged();
  return row;
}
export async function linkedBilling(storage: Storage, scope: TenantScope, link: Item, id: string) {
  const ref = billingId.parse(link.billing);
  const row = await readBilling(storage, scope, ref);
  if (link.note !== id || link.sk !== keys.deliveryBillingLink(scope, id, ref).sk || link.invoice !== row.invoice ||
      link.review_sha256 !== row.review_sha256 || !row.notes.some(item => item.id === id)) throw damaged();
  return billing.parse(row);
}

/** Move only the selected lines. A version precondition protects the whole balance in both directions. */
function move(unit: UnitOfWork, scope: TenantScope, original: SavedNote, source: Source, updated: SavedNote['updated'], release = false) {
  const delta = new Map(source.lines.map(entry => [entry.line, units(entry.quantity)]));
  if (updated.at < original.updated.at || delta.size !== source.lines.length) throw conflict();
  const quantities = original.quantities.map(entry => {
    const quantity = delta.get(entry.line);
    if (!quantity) return entry;
    delta.delete(entry.line);
    const difference = release ? -quantity : quantity;
    const committed = units(entry.committed) + difference;
    const remaining = units(entry.remaining) - difference;
    if (committed < 0n || remaining < 0n) throw conflict();
    return { ...entry, committed: unitsToDecimal(committed, 'quantity'), remaining: unitsToDecimal(remaining, 'quantity') };
  });
  if (delta.size) throw damaged();
  writeNote(unit, scope, { ...original, updated, quantities, version: original.version + 1 }, digestOf(original));
}

export async function reserve(storage: Storage, access: CompanyAccess, input: BillingInput, prepare: PrepareSale, locale: Locale, now: () => Date) {
  const { scope } = access;
  const actor = author(access);
  const request_sha256 = digestOf({ actor, input });
  const ref = keys.deliveryBillingReference(scope, digestOf(input.reference));
  const existing = async () => {
    const claim = await storage.repository.read(scope, ref);
    if (!claim) return;
    if (claim.request_sha256 !== request_sha256) throw conflict();
    const row = await readBilling(storage, scope, billingId.parse(claim.id));
    if (row.request_sha256 !== request_sha256 || row.reference !== input.reference) throw damaged();
    return { row: billing.parse(row), created: false };
  };
  const replay = await existing();
  if (replay) return replay;
  try {
    const { originals, sale, facts, projected } = await plan(storage, access, input, prepare, locale);
    if (projected.review_sha256 !== input.review_sha256 || facts.document_total !== input.expected_total) throw conflict();
    const instant = now();
    const id = 'dbi_' + ulid(instant.getTime());
    const created = instant.toISOString();
    const snapshot = { object: 'delivery_billing', ...facts, review_sha256: projected.review_sha256, id, created, actor,
      status: 'committed', release: null, request_sha256, basis_sha256: basis(sale.invoice), version: 1 };
    const origin = { id, review_sha256: projected.review_sha256, draft_review_hash: facts.draft_review_hash };
    const result = await sale.create({ origin_deliveries: origin }, (unit, invoice) => {
      const row = stored.parse({ ...snapshot, invoice: invoice.id });
      writeBilling(unit, scope, row);
      unit.put({ ...ref, tenant: stampOf(scope), id, request_sha256 }, { when: when.itemAbsent, label: 'reference' });
      for (const [i, note] of originals.entries()) {
        move(unit, scope, note, facts.notes[i]!, { actor, at: created });
        unit.put({ ...keys.deliveryBillingLink(scope, note.id, id), tenant: stampOf(scope), billing: id,
          note: note.id, invoice: invoice.id, review_sha256: row.review_sha256 }, { when: when.itemAbsent, label: 'link' });
      }
    });
    return { row: billing.parse({ ...snapshot, invoice: result.id }), created: true };
  } catch (error) {
    if (error instanceof UnitOfWorkConflict || (error instanceof ProblemError && error.code === 'delivery_note_conflict')) {
      const repeat = await existing();
      if (repeat) return repeat;
      throw conflict();
    }
    throw error;
  }
}

/** Every persisted DDT reference must be backed by the same live reservation. No change to a sale
 * or its status can swap the source, remove lines or free goods for a second invoice. */
export async function guardBilling(storage: Storage, unit: UnitOfWork, access: Pick<CompanyAccess, 'scope' | 'actor' | 'subject'>, record: InvoiceRecord,
  purpose: { release: 'draft_deleted' | 'invoice_voided'; at: string } | { profile?: CompanyFiscalProfile }) {
  const document = documentOf(record);
  const origin = record.origin_deliveries;
  if (!origin) {
    if (document.references?.delivery_notes) throw conflict();
    return;
  }
  const { scope } = access;
  const releasing = 'release' in purpose;
  if (releasing) requirePermission(access.subject, 'delivery_notes.write');
  const row = await readBilling(storage, scope, origin.id);
  if (row.status !== 'committed' || row.invoice !== record.id || row.review_sha256 !== origin.review_sha256 ||
      row.draft_review_hash !== origin.draft_review_hash || row.basis_sha256 !== basis(document)) throw conflict();
  const stamp = releasing ? { actor: author(access), at: purpose.at } : undefined;
  const notes = await Promise.all(row.notes.map(item => readNote(storage, scope, item.id)));
  for (const [i, note] of notes.entries()) {
    const source = row.notes[i]!;
    if (note.status !== 'dispatched' || note.terms_sha256 !== source.terms_sha256 || digestOf(note.dispatch) !== source.dispatch_sha256 ||
        note.number !== source.number || note.version <= source.version || note.details.customer !== row.customer ||
        source.lines.some(line => units(note.quantities[line.line - 1]!.committed) < units(line.quantity))) throw conflict();
    if (stamp) move(unit, scope, note, source, stamp, true);
    else if (!releasing && purpose.profile && !sameIssuer(note, purpose.profile)) throw conflict();
  }
  // Other reservations only change available quantities. They cannot change dispatch or these
  // assignments. Only release can end this booking and it must also update the invoice version.
  if (releasing && stamp) {
    writeBilling(unit, scope, { ...row, status: 'released', version: 2, release: { ...stamp, reason: purpose.release } });
  } else unit.check(keys.entity(scope, 'DBI', row.id), when.eq('record_sha256', digestOf(row)), 'version');
}
