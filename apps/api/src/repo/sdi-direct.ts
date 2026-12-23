import { createHash } from 'node:crypto';
import { ConditionFailedError, when, type KeyValueStore, type Key } from '@openfatture/storage';
import { idempotencyKey, type ArtifactRef } from '@openfatture/providers/contract';
import type { SupplierLookup } from './purchase-index.js';
import { recordUsage } from './usage.js';
import { Repository } from './index.js';
import { gsi1, keys } from './keys.js';
import { invoiceRecordSchema, INVOICE_ID } from './invoices.js';
import { entityOf } from './entities.js';
import { JobStore, readAttempts, transmissionOf, MAX_ATTEMPTS } from './transmissions.js';
import { owns, stampOf, tenantScope, type TenantScope } from './scope.js';
import { fenceDirectBinding } from './sdi-binding.js';
import { UnitOfWorkConflict, type UnitOfWork } from './unit-of-work.js';

export const SDI_ACTOR = { type: 'system', name: 'sdicoop-production' } as const;
export interface SentFile {
  scope: TenantScope; invoice: string; number: number; fileName: string; sha256: string;
}

function nameGuard(fileName: string): Key {
  const match = /^(IT[0-9]{11})_([0-9A-Z]{5})\.xml$/.exec(fileName);
  if (!match) throw new Error('Invalid production filename');
  return keys.fileName(match[1]!, match[2]!);
}

/** A deterministic ULID-shaped ID scoped by the tenant partition. Distinct from the SdI delivery ID. */
export function receivedId(sdiId: string, testCompany?: string): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let n = BigInt('0x' + createHash('sha256').update((testCompany ? 'sdicoop:test:' + testCompany + ':' : 'sdicoop:prod:incoming:') + sdiId).digest('hex').slice(0, 32));
  let id = '';
  for (let i = 0; i < 26; i++) { id = alphabet[Number(n % 32n)]! + id; n /= 32n; }
  return 'rin_' + id;
}
export interface Incoming {
  lookup?: SupplierLookup;
  vat: string; sdiId: string; receivedAt: string; fileName: string; file: ArtifactRef; metadata: ArtifactRef;
}

export class SdiLedger {
  readonly repository: Repository;
  readonly jobs: JobStore;
  constructor(private readonly kv: KeyValueStore) {
    this.repository = new Repository(kv);
    this.jobs = new JobStore(kv);
  }

  /** Part of the transaction that consumes the queued job, never a separate, reversible reservation. */
  reserve(unit: UnitOfWork, file: SentFile) {
    const { scope, invoice, number, fileName, sha256 } = file;
    if (scope.mode !== 'live') throw new Error('Invalid scope for SdI');
    unit.put({ ...nameGuard(fileName), owner: invoice, account: scope.account, company: scope.company, invoice, number, fileName, sha256 },
      { when: when.itemAbsent, label: 'sdi_filename' });
  }

  async sentFile(fileName: string, sha256: string): Promise<SentFile> {
    const row = await this.kv.get(nameGuard(fileName));
    if (!row || row.fileName !== fileName || row.sha256 !== sha256 || typeof row.account !== 'string' || typeof row.company !== 'string' ||
        typeof row.invoice !== 'string' || !INVOICE_ID.test(row.invoice) || row.owner !== row.invoice ||
        typeof row.number !== 'number' || !Number.isInteger(row.number) || row.number < 1 || row.number > MAX_ATTEMPTS) throw new Error('Unmatched SdI file');
    const scope = tenantScope({ account: row.account, company: row.company, mode: 'live' });
    return { scope, invoice: row.invoice, number: row.number, fileName, sha256 };
  }

  /** The route comes from a stamped job or immutable filename guard. Validate all records afresh. */
  async load(scope: TenantScope, invoiceId: string, number: number) {
    if (scope.mode !== 'live' || !INVOICE_ID.test(invoiceId)) throw new Error('Invalid production invoice');
    const [item, rows] = await Promise.all([
      this.kv.get(keys.entity(scope, 'INV', invoiceId)), readAttempts(this.kv, scope, invoiceId),
    ]);
    if (!item || !owns(scope, item) || rows.some(row => !owns(scope, row)) || rows.length > MAX_ATTEMPTS) throw new Error('Invalid SdI ownership');
    const invoice = entityOf(invoiceRecordSchema, item);
    const attempts = rows.map(transmissionOf);
    const stored = attempts.find(entry => entry.attempt.number === number);
    if (!invoice.livemode || invoice.id !== invoiceId || !stored || attempts.some(({ attempt: a }, i) =>
      a.invoice_id !== invoiceId || a.number !== i + 1 || a.test_scenario || a.idempotency_key !== idempotencyKey(invoiceId, a.number))
      || stored.attempt.adapter !== 'sdi-direct') throw new Error('Invalid production attempt');
    return { invoice, attempts, stored };
  }

  /**
   * Both directions are write-once. A crash before updating the invoice leaves a resumable claim.
   * Neither the response nor a racing receipt can change the file of an already claimed IdSdI.
   */
  async identify(file: SentFile, sdiId: string) {
    if (!/^[1-9]\d{0,11}$/.test(sdiId)) throw new Error('Invalid SdI ID');
    const pair = [keys.pointer('SDIID', 'sdicoop', 'prod', sdiId), keys.pointer('PREF', 'sdicoop', 'prod', file.fileName)];
    const fields = { account: file.scope.account, company: file.scope.company, invoice: file.invoice, number: file.number, sha256: file.sha256, fileName: file.fileName, sdiId };
    try {
      await this.kv.transact(pair.map(key => ({ put: { ...key, ...fields }, when: when.itemAbsent })));
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
      const rows = await Promise.all(pair.map(key => this.kv.get(key)));
      if (rows.some(row => !row || Object.entries(fields).some(([name, value]) => row[name] !== value))) throw new Error('SdI correlation conflict');
    }
  }

  /** An SdI recipient code identifies a channel with potentially many companies. Only a verified VAT claim routes. */
  async receive(input: Incoming, archive?: (scope: TenantScope, delivery: Incoming) => Promise<Pick<Incoming, 'file' | 'metadata'>>): Promise<'received' | 'duplicate'> {
    const { vat, sdiId, receivedAt, fileName, file, metadata } = input;
    if (!/^[1-9]\d{0,11}$/.test(sdiId)) throw new Error('Invalid received ID');
    const claim = await this.kv.get(keys.vatClaim(vat));
    const company = typeof claim?.company === 'string' && claim.owner === claim.company && await this.repository.companyRecord(claim.company);
    if (!company) throw new Error('Unclaimed recipient');
    const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
    const bound = await this.repository.directBinding(scope);
    if (bound?.vat !== vat) throw new Error('Inactive recipient');
    const id = receivedId(sdiId);
    const pointer = keys.pointer('SDIID', 'sdicoop_in', 'prod', sdiId);
    const route = { company: scope.company, account: scope.account, sha256: file.sha256, fileName };
    try { await this.kv.put({ ...pointer, ...route }, when.itemAbsent); } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
      const existing = await this.kv.get(pointer);
      if (!existing || Object.entries(route).some(([k, v]) => existing[k] !== v)) throw new Error('Incoming SdI ID conflict');
    }
    const refs = archive ? await archive(scope, input) : { file, metadata };
    const key = keys.entity(scope, 'RIN', id);
    const unit = this.repository.unitOfWork(scope, SDI_ACTOR);
    fenceDirectBinding(unit, scope, bound);
    recordUsage(unit, scope, SDI_ACTOR, 'inbound_received', id, receivedAt);
    const object = { object: 'received_invoice', id, livemode: true, sdi_id: sdiId, received_at: receivedAt, file_name: fileName, sha256: file.sha256 };
    unit.put({
      ...key, ...gsi1(scope, 'RIN', [receivedAt], id), tenant: stampOf(scope), ...object, version: 1,
      ...(input.lookup && { lookup: input.lookup }), file: { ...refs.file }, metadata: { ...refs.metadata },
    }, { when: when.itemAbsent, label: 'receipt' });
    try {
      await unit.commit({ event: { type: 'received_invoice.created', object }, audit: { action: 'sdicoop.receive', target: id, details: { sdi_id: sdiId } } });
      return 'received';
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict) || !error.labels.includes('receipt')) throw error;
      const existing = await this.repository.read(scope, key);
      const priorMetadata = existing?.metadata;
      if (existing?.sdi_id !== sdiId || existing.sha256 !== file.sha256 || existing.file_name !== fileName ||
        !priorMetadata || typeof priorMetadata !== 'object' || !('sha256' in priorMetadata) || priorMetadata.sha256 !== metadata.sha256) {
        throw new Error('Conflicting receipt');
      }
      return 'duplicate';
    }
  }
}
