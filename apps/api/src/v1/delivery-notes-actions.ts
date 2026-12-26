import { decimalToUnits, todayInRome } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requireLiveActivated, requirePermission } from './authz.js';
import { author, digestOf, sellerOf, type PrepareSale } from './commercial.js';
import { ulid } from './context.js';
import { noteId, savedNote, type Change, type Create, type SavedNote } from './delivery-notes-schema.js';
import { conflict, damaged, readNote, sequence, termDigest, writeNote } from './delivery-notes-store.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';

type Entry = Create['details'];
type Event = 'created' | 'revised' | 'cancelled' | 'issued' | 'dispatched';
type Working = { storage: Storage; access: CompanyAccess; now: () => Date; prepare: PrepareSale; locale: Locale };

function unsupported(locale: Locale) {
  return new ProblemError('validation_failed', { errors: [{ code: 'delivery_note.unsupported', pointer: '/details',
    detail: locale === 'it' ? 'Controlla data, vettore, beni e recapito. Sono ammesse vendite ordinarie tra imprese italiane, da S.r.l. RF01 con IVA immediata.'
      : 'Check the date, carrier, goods and customer. Only ordinary Italian business sales from RF01 limited companies with immediate VAT are supported.' }] });
}
export const asLine = ({ vat_rate: rate, ...line }: Entry['lines'][number]) => ({ ...line, vat: { rate } });
async function controlled({ access, prepare, locale }: Working, details: Entry, unit: UnitOfWork, at: Date) {
  const { shipping, customer, date, lines } = details;
  const start = shipping.starts_at ? new Date(shipping.starts_at) : null;
  if (date < todayInRome(at) || Number(date.slice(0, 4)) > 2999 ||
      (shipping.transport_by === 'carrier') !== !!shipping.carrier ||
      (start && (Number.isNaN(start.getTime()) || todayInRome(start) !== date || start <= at))) throw unsupported(locale);
  // A planned shipment has no invoice date. Validate the commercial details as of today.
  // Issue repeats this check on the shipping day. Consolidation will use the actual delivery dates.
  const sale = await prepare(access, { document_type: 'TD24', customer, date: todayInRome(at), lines: lines.map(asLine) }, locale);
  const { profile, profileVersion } = sale.scope;
  const { invoice, buyerVersion } = sale;
  if (profile.segment !== 'societa' || profile.activity_kind !== 'business' || !['srl', 'srls'].includes(profile.legal_form) ||
      profile.tax_regime !== 'RF01' || invoice.customer_details.type !== 'it_business' || !buyerVersion ||
      invoice.customer_details.vat_number === profile.identity.vat_number || invoice.delivery.channel === 'pa_office' ||
      invoice.lines.length !== lines.length || invoice.lines.some(line => line.derived || decimalToUnits(line.amount, 'amount') <= 0n) ||
      invoice.vat_summary.some(line => line.esigibilita && line.esigibilita !== 'I') ||
      invoice.social_security.length || invoice.withholding_taxes.length || invoice.stamp_duty.applies || invoice.sdi_blocked) throw unsupported(locale);
  sale.fence(unit);
  const { name, vat_number, tax_code, address } = invoice.customer_details;
  return { details, issuer: sellerOf(profile), profile_version: profileVersion, customer_version: buyerVersion,
    buyer: { name, vat_number, ...(tax_code && { tax_code }), address },
    quantities: lines.map(({ quantity }, i) => ({ line: i + 1, quantity, remaining: quantity, committed: '0.00' })) };
}

const startUnit = ({ access: { scope, actor, company }, storage }: Working) =>
  storage.repository.unitOfWork(scope, actor, company.sandbox_only ? { sandbox: true } : {});

async function save(work: Working, unit: UnitOfWork, row: SavedNote, verb: Event, request_sha256: string) {
  const { scope } = work.access;
  const { id, version } = row;
  writeNote(unit, scope, row);
  const state_sha256 = digestOf(row);
  unit.put({ ...keys.deliveryNoteAction(scope, id, version), tenant: stampOf(scope), id, version, verb, request_sha256, state_sha256 },
    { when: when.itemAbsent, label: 'ddt_step' });
  const action = `delivery_note.${verb}` as const;
  if (verb === 'issued' && (row.details.date !== todayInRome(work.now()) ||
      (row.details.shipping.starts_at && new Date(row.details.shipping.starts_at) <= work.now()))) throw conflict();
  await unit.commit({ event: { type: action, object: { id, version } },
    audit: { action, target: id, details: { version, state_sha256, terms_sha256: row.terms_sha256 } } });
}

export async function register(work: Working, body: Create) {
  const { access, now, storage } = work;
  requirePermission(access.subject, 'customers.read');
  const { scope } = access;
  const actor = author(access);
  const request = digestOf({ actor, body });
  const ref = keys.deliveryNoteReference(scope, digestOf(body.reference));
  const winner = async () => {
    const claim = await storage.repository.read(scope, ref);
    if (!claim) return;
    if (!noteId.safeParse(claim.id).success) throw damaged();
    if (claim.request_sha256 !== request) throw conflict();
    const row = await readNote(storage, scope, String(claim.id));
    if (row.reference !== body.reference) throw damaged();
    return { row, created: false };
  };
  const existing = await winner();
  if (existing) return existing;
  const unit = startUnit(work);
  const instant = now();
  const id = 'ddt_' + ulid(instant.getTime());
  const created = { actor, at: instant.toISOString() };
  const row = savedNote.parse({ object: 'delivery_note', id, company: scope.company, livemode: scope.mode === 'live',
    reference: body.reference, created, updated: created, version: 1, status: 'draft', number: null,
    issuance: null, cancellation: null, dispatch: null, terms_sha256: '0'.repeat(64),
    ...await controlled(work, body.details, unit, instant) });
  row.terms_sha256 = termDigest(row);
  unit.put({ ...ref, tenant: stampOf(scope), request_sha256: request, id }, { when: when.itemAbsent, label: 'ddt_reference' });
  try {
    await save(work, unit, row, 'created', request);
    return { row, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const recovery = await winner();
    if (!recovery) throw conflict();
    return recovery;
  }
}

async function change(work: Working, current: SavedNote, body: Change, unit: UnitOfWork): Promise<[SavedNote, Event]> {
  const { access, storage, now } = work;
  const { scope } = access;
  const instant = now();
  const updated = { at: instant.toISOString(), actor: author(access) };
  const base = { ...current, updated, version: current.version + 1 };
  if (updated.at < current.updated.at || current.version !== body.version || digestOf(current) !== body.state_sha256) throw conflict();
  if ('action' in body) {
    if (current.status !== 'issued' || !current.issuance || !current.number) throw conflict();
    const evidence = { ...updated, evidence_sha256: body.evidence_sha256 };
    if (body.action === 'cancel_unused') return [{ ...base, status: 'cancelled', cancellation: evidence }, 'cancelled'];
    const start = current.details.shipping.starts_at;
    if (start && new Date(start) > instant) throw conflict();
    return [{ ...base, status: 'dispatched', dispatch: evidence }, 'dispatched'];
  }
  if (current.status !== 'draft') throw conflict();
  if ('discard_unissued' in body) return [{ ...base, status: 'cancelled', cancellation: { ...updated, evidence_sha256: null } }, 'cancelled'];
  if ('details' in body) {
    const next = savedNote.parse({ ...base, ...await controlled(work, body.details, unit, instant) });
    next.terms_sha256 = termDigest(next);
    return [next, 'revised'];
  }

  requireLiveActivated(access.company, scope.mode);
  if (current.details.date !== todayInRome(instant)) throw conflict();
  const snapshot = await controlled(work, current.details, unit, instant);
  if (termDigest({ ...current, ...snapshot }) !== current.terms_sha256) throw conflict();
  if (scope.mode === 'live') {
    const binding = await storage.repository.directBinding(scope);
    if (!binding || binding.company.version !== access.company.version || binding.profile.version !== current.profile_version) throw conflict();
    // controlled already locked the profile. Suspension and activation bump META.
    unit.check(keys.company(scope), when.eq('version', binding.company.version), 'version');
  }
  const register = await sequence(storage, scope, current.details.date);
  if (register.number !== body.expected_number) throw conflict();
  register.take(unit, current.id);
  return [{ ...base, status: 'issued', number: register.number, issuance: updated }, 'issued'];
}

export async function advance(work: Working, id: string, body: Change) {
  const { access, storage } = work;
  const { scope } = access;
  if ('details' in body || 'expected_number' in body) requirePermission(access.subject, 'customers.read');
  const request = digestOf({ actor: author(access), body });
  const recover = async () => {
    const step = await storage.repository.read(scope, keys.deliveryNoteAction(scope, id, body.version + 1));
    if (!step || step.request_sha256 !== request || step.id !== id || step.version !== body.version + 1) throw conflict();
    const row = await readNote(storage, scope, id);
    if (row.version < body.version + 1 || (row.version === body.version + 1 && digestOf(row) !== step.state_sha256)) throw damaged();
    return row;
  };
  const current = await readNote(storage, scope, id);
  if (current.version !== body.version) return recover();
  const unit = startUnit(work);
  try {
    const [next, verb] = await change(work, current, body, unit);
    await save(work, unit, next, verb, request);
    return next;
  } catch (error) {
    if (error instanceof UnitOfWorkConflict || (error instanceof ProblemError && error.code === 'delivery_note_conflict')) return recover();
    throw error;
  }
}
