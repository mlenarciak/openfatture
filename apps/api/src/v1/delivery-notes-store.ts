import { decimalToUnits, todayInRome } from '@openfatture/domain';
import { when, type Item } from '@openfatture/storage';
import { keys, stampOf, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { digestOf } from './commercial.js';
import { savedNote, summary, type SavedNote } from './delivery-notes-schema.js';
import { ProblemError } from './errors/problem.js';

export const conflict = () => new ProblemError('delivery_note_conflict');
export const damaged = () => new ProblemError('service_unavailable');
export const units = (amount: string) => decimalToUnits(amount, 'quantity');

export function termDigest(row: SavedNote) {
  const { object, id, company, livemode, reference, details, buyer, issuer, profile_version, customer_version } = row;
  return digestOf({ object, id, company, livemode, reference, details, buyer, issuer, profile_version, customer_version });
}

function integrity(row: SavedNote) {
  const { details, quantities, status, number, issuance, dispatch, cancellation } = row;
  if (termDigest(row) !== row.terms_sha256 || row.issuer.tax_regime !== 'RF01' ||
      (details.shipping.transport_by === 'carrier') !== !!details.shipping.carrier ||
      (details.shipping.starts_at && todayInRome(new Date(details.shipping.starts_at)) !== details.date) ||
      (status === 'dispatched') !== !!dispatch || (status === 'cancelled') !== !!cancellation ||
      !!issuance !== !!number || (!!issuance !== (status === 'dispatched' || status === 'issued' || !!cancellation?.evidence_sha256)) ||
      (number && !number.startsWith('OF-DDT-' + details.date.slice(0, 4) + '-')) ||
      (issuance && todayInRome(new Date(issuance.at)) !== details.date) ||
      (dispatch && issuance && dispatch.at < issuance.at) || row.created.at > row.updated.at ||
      !details.lines.length || details.lines.length > 50 || quantities.length !== details.lines.length ||
      quantities.some(({ line, quantity, committed, remaining }, i) => line !== i + 1 || quantity !== details.lines[i]!.quantity ||
        units(committed) + units(remaining) !== units(quantity) || (status !== 'dispatched' && units(committed) !== 0n))) throw damaged();
}
export function checked(scope: TenantScope, raw: Item) {
  const parsed = savedNote.safeParse(raw);
  if (!parsed.success) throw damaged();
  const row = parsed.data;
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'DDT', row.id).sk ||
      raw.state_sha256 !== digestOf(row)) throw damaged();
  integrity(row);
  return row;
}
export async function readNote(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'DDT', id);
  if (!raw) throw new ProblemError('resource_not_found');
  return checked(scope, raw);
}
export function writeNote(unit: UnitOfWork, scope: TenantScope, value: SavedNote, previous?: string) {
  const row = savedNote.parse(value);
  integrity(row);
  const item = { ...keys.entity(scope, 'DDT', row.id), tenant: stampOf(scope), ...row, state_sha256: digestOf(row) };
  // A consolidation may update 20 header rows in the same transaction as the resulting sale.
  if (Buffer.byteLength(JSON.stringify(item)) > 120 * 1024) throw new ProblemError('payload_too_large');
  const before = row.version === 1 ? when.itemAbsent : when.eq('version', row.version - 1);
  unit.put(item as Item, { when: previous ? when.and(before, when.eq('state_sha256', previous)) : before, label: previous ? 'version' : 'delivery_note' });
}
export async function sequence(storage: Storage, scope: TenantScope, date: string) {
  const year = Number(date.slice(0, 4));
  const key = keys.deliveryNoteCounter(scope, year);
  const current = await storage.repository.read(scope, key);
  const last = current ? current.last : 0;
  if (typeof last !== 'number' || !Number.isSafeInteger(last) || last < 0 ||
      (current && (last < 1 || current.year !== year || current.company !== scope.company))) throw damaged();
  const number = last < 999999 ? 'OF-DDT-' + year + '-' + String(last + 1).padStart(6, '0') : null;
  return {
    number,
    take(unit: UnitOfWork, id: string) {
      if (!number) throw conflict();
      unit.put({ ...key, tenant: stampOf(scope), company: scope.company, year, last: last + 1 }, {
        when: current ? when.eq('last', last) : when.itemAbsent, label: 'ddt_sequence',
      });
      unit.put({ ...keys.deliveryNoteNumber(scope, digestOf(number)), tenant: stampOf(scope), id, number },
        { when: when.itemAbsent, label: 'ddt_number' });
    },
  };
}

export async function present(storage: Storage, scope: TenantScope, row: SavedNote) {
  const next_number = row.status === 'draft' ? (await sequence(storage, scope, row.details.date)).number : null;
  return { ...row, state_sha256: digestOf(row), next_number };
}

export function header(row: SavedNote) {
  const { object, id, company, livemode, reference, version, status, number, updated } = row;
  return summary.parse({ object, id, company, livemode, reference, version, status, number, updated,
    state_sha256: digestOf(row), date: row.details.date, customer: row.details.customer, customer_name: row.buyer.name,
    available: status === 'dispatched' && row.quantities.some(item => units(item.remaining) > 0n) });
}
