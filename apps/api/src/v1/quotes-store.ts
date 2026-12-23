import { decimalToUnits, todayInRome, type Invoice } from '@openfatture/domain';
import { when, type Item } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { author, digestOf, sellerOf, type PrepareSale } from './commercial.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { offerOf, quoteId, stored, summary, type DecisionInput, type Quote, type QuoteInput, type Stored } from './quotes-schema.js';

export const changed = () => new ProblemError('quote_conflict');
const damaged = () => new ProblemError('service_unavailable');
export const documentOfQuote = (row: Stored) => row.document as unknown as Invoice;
function terms(row: Stored) {
  const { version: _version, quote_sha256: _digest, request_sha256: _request, decision: _decision, conversion: _conversion, document: _document, ...heading } = row;
  return { ...heading, offer: offerOf(documentOfQuote(row), row.livemode) };
}
export function presentQuote(row: Stored, now: Date): Quote {
  const { quote_sha256, decision, conversion } = row;
  const status = conversion ? 'converted' : decision ? ({ accept: 'accepted', decline: 'declined', withdraw: 'withdrawn' } as const)[decision.action]
    : row.valid_until < todayInRome(now) ? 'expired' : 'open';
  return { ...terms(row), quote_sha256, decision, conversion, status };
}
export function quoteSummary(row: Stored, now: Date) {
  const { id, company, livemode, object, reference, valid_until, created, status, offer, quote_sha256, conversion } = presentQuote(row, now);
  const buyer = offer.customer_details;
  return summary.parse({ id, company, livemode, object, reference, valid_until, created, status, date: offer.date,
    customer_name: 'name' in buyer ? buyer.name : buyer.first_name + ' ' + buyer.last_name, document_total: offer.totals.document_total,
    quote_sha256, invoice: conversion?.invoice ?? null });
}

export function checked(scope: TenantScope, raw: Item) {
  const row = stored.parse(raw);
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'QTE', row.id).sk ||
      raw.record_sha256 !== digestOf(row) || digestOf(terms(row)) !== row.quote_sha256 ||
      row.version !== (row.conversion ? 3 : row.decision ? 2 : 1)) throw damaged();
  if (row.decision) {
    const { decision_sha256, ...facts } = row.decision;
    if (facts.quote_sha256 !== row.quote_sha256 || digestOf(facts) !== decision_sha256) throw damaged();
  }
  if (row.conversion && (row.decision?.action !== 'accept' || row.conversion.decision_sha256 !== row.decision.decision_sha256)) throw damaged();
  return row;
}
export async function readQuote(storage: Storage, scope: TenantScope, id: string) {
  const row = await storage.repository.entity(scope, 'QTE', id);
  if (!row) throw new ProblemError('resource_not_found');
  return checked(scope, row);
}
export function writeQuote(unit: UnitOfWork, scope: TenantScope, row: Stored) {
  const data = stored.parse(row);
  const item = { ...keys.entity(scope, 'QTE', data.id), tenant: stampOf(scope), ...data, record_sha256: digestOf(data) };
  // Leave room for both decisions and the final link even on very large offers.
  if (Buffer.byteLength(JSON.stringify(item)) > 372 * 1024 + (row.version - 1) * 2048) throw new ProblemError('payload_too_large');
  unit.put(item as Item, { when: data.version === 1 ? when.itemAbsent : when.eq('version', data.version - 1), label: 'quote' });
}

export async function createQuote(storage: Storage, access: CompanyAccess, body: QuoteInput, prepare: PrepareSale, now: Date, locale: Locale) {
  const { scope } = access;
  if (typeof body.offer.customer === 'string') requirePermission(access.subject, 'customers.read');
  const repo = storage.repository;
  const actor = author(access);
  const request_sha256 = digestOf({ actor, body });
  const ref = keys.quoteReference(scope, digestOf(body.reference));
  const again = async () => {
    const claim = await repo.read(scope, ref);
    if (!claim) return;
    if (!quoteId.safeParse(claim.id).success) throw damaged();
    const row = await readQuote(storage, scope, String(claim.id));
    if (row.reference !== body.reference) throw damaged();
    if (row.request_sha256 !== request_sha256) throw changed();
    return { row, created: false };
  };
  const existing = await again();
  if (existing) return existing;
  const sale = await prepare(access, body.offer, locale);
  const invoice = sale.invoice;
  if (invoice.type !== 'invoice' || invoice.document_type !== 'TD01' || invoice.operation_regime ||
      invoice.sdi_blocked || invoice.document_channel !== 'sdi' || invoice.delivery.channel === 'pa_office' ||
      decimalToUnits(invoice.totals.document_total, 'amount') <= 0n) {
    throw new ProblemError('validation_failed', { errors: [{ code: 'quote.unsupported', pointer: '/offer', detail: locale === 'it'
      ? 'Usa una vendita TD01 positiva, RF01 o RF19, senza PA né prestazioni sanitarie escluse dallo SdI.'
      : 'Use a positive RF01 or RF19 TD01 sale. Public administration and health services outside SdI are excluded.' }] });
  }
  const offer = offerOf(invoice, access.mode === 'live');
  if (invoice.date !== todayInRome(now) || body.valid_until < invoice.date || body.review_hash !== offer.review_hash) throw changed();
  const id = 'qte_' + ulid(now.getTime());
  const heading = {
    object: 'quote' as const, id, company: scope.company, livemode: access.mode === 'live', reference: body.reference, valid_until: body.valid_until,
    created: now.toISOString(), actor, profile_version: sale.scope.profileVersion, customer_version: sale.buyerVersion, issuer: sellerOf(sale.scope.profile),
  };
  const row = stored.parse({ ...heading, document: JSON.parse(JSON.stringify(invoice)), version: 1, request_sha256,
    quote_sha256: digestOf({ ...heading, offer }), decision: null, conversion: null });
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  sale.fence(unit);
  writeQuote(unit, scope, row);
  unit.put({ ...ref, tenant: stampOf(scope), id }, { when: when.itemAbsent, label: 'reference' });
  try {
    await unit.commit({ event: { type: 'quote.created', object: { id } }, audit: { action: 'quote.created', target: id, details: { quote_sha256: row.quote_sha256 } } });
    return { row, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await again();
    if (winner) return winner;
    throw changed();
  }
}

export async function recordDecision(storage: Storage, access: CompanyAccess, id: string, input: DecisionInput, now: Date) {
  const { scope } = access;
  const { evidence_checked: _checked, ...fields } = input;
  const facts = { ...fields, actor: author(access) };
  const existing = (row: Stored) => {
    if (!row.decision) return false;
    const { decision_sha256: _digest, recorded_at: _at, ...winner } = row.decision;
    if (digestOf(winner) !== digestOf(facts)) throw changed();
    return true;
  };
  const row = await readQuote(storage, scope, id);
  if (existing(row)) return row;
  const today = todayInRome(now);
  if (input.quote_sha256 !== row.quote_sha256 || input.occurred_on < documentOfQuote(row).date ||
      input.occurred_on > today || today > row.valid_until || input.evidence_sha256 === row.quote_sha256) throw changed();
  const choice = { ...facts, recorded_at: now.toISOString() };
  const next = { ...row, version: 2, decision: { ...choice, decision_sha256: digestOf(choice) } };
  const unit = storage.repository.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  writeQuote(unit, scope, next);
  try {
    await unit.commit({ event: { type: 'quote.decided', object: { id } }, audit: { action: 'quote.decided', target: id, details: {
      action: input.action, decision_sha256: next.decision.decision_sha256,
    } } });
    return next;
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await readQuote(storage, scope, id);
    if (existing(winner)) return winner;
    throw changed();
  }
}
