import type { z } from 'zod';
import { when } from '@openfatture/storage';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { MAX_EVIDENCE_BYTES, type ArtifactStore, type FiscalArchive } from '../artifacts.js';
import { gsi1, keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope } from '../repo/index.js';
import { todayInRome } from '@openfatture/domain';
import { lookupFor } from '../repo/purchase-index.js';
import { recordUsage } from '../repo/usage.js';
import { receivedId } from '../repo/sdi-direct.js';
import { archiveKey } from '../sdi/storage.js';
import type { CompanyAccess } from './auth.js';
import { ProblemError } from './errors/problem.js';
import { inspectSource, schemaSelection, sha256 } from './invoice-files.js';
import { sampleInvoice } from './purchases-sample.js';
import { simulation, storedDelivery, type StoredDelivery, type testInput } from './purchases-schema.js';

export interface PurchasePorts {
  storage: Storage; archive: FiscalArchive | undefined; artifacts: ArtifactStore;
  worker: FatturapaWorker | undefined; now: () => Date;
}

const missing = () => new ProblemError('resource_not_found');
const unavailable = () => new ProblemError('service_unavailable');

export async function source(ports: PurchasePorts, scope: TenantScope, id: string) {
  const item = await ports.storage.repository.entity(scope, 'RIN', id);
  return checkedDelivery(scope, id, item);
}

export function checkedDelivery(scope: TenantScope, id: string, item: unknown) {
  if (!item) throw missing();
  const value = storedDelivery.safeParse(item);
  if (!value.success || value.data.id !== id || value.data.livemode !== (scope.mode === 'live') ||
    value.data.file.sha256 !== value.data.sha256 || (scope.mode === 'test') !== !!value.data.simulation ||
    receivedId(value.data.sdi_id, scope.mode === 'test' ? scope.company : undefined) !== id) throw missing();
  return value.data;
}

/** Never use a path from the incoming row itself, or fall back from one store/mode to the other. */
export async function partBytes(ports: PurchasePorts, scope: TenantScope, row: StoredDelivery, field: 'original' | 'metadata') {
  const info = field === 'original' ? row.file : row.metadata;
  if (!info) return;
  let bytes;
  try {
    if (scope.mode === 'live') {
      if (!ports.archive?.readIncoming) throw unavailable();
      bytes = await ports.archive.readIncoming(archiveKey(field === 'original' ? 'received' : 'metadata', scope.company, info.sha256));
    } else {
      if (!ports.artifacts.readEvidence) throw unavailable();
      bytes = await ports.artifacts.readEvidence({ company: scope.company, livemode: false, sha256: info.sha256 });
    }
  } catch { throw unavailable(); }
  return bytes && bytes.length === info.bytes && sha256(bytes) === info.sha256 ? bytes : undefined;
}

function simulatedMetadata(input: z.output<typeof testInput>, hash: string) {
  if (input.metadata === 'missing') return null;
  const digest = input.metadata === 'wrong_hash' ? '0'.repeat(64) : hash;
  return Buffer.from('<m:FileMetadati xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" versione="1.0">' +
    '<IdentificativoSdI>' + input.sdi_id + '</IdentificativoSdI><NomeFile>' + input.file_name + '</NomeFile><Hash>' + digest +
    '</Hash><CodiceDestinatario>TEST000</CodiceDestinatario><Formato>FPR12</Formato><TentativiInvio>1</TentativiInvio>' +
    '<MessageId>123456789</MessageId></m:FileMetadati>');
}

/** Test-only deliveries never use production routing, global SdI pointers or a fiscal archive. */
export async function simulate(ports: PurchasePorts, access: CompanyAccess, input: z.output<typeof testInput>) {
  const { scope } = access;
  if (scope.mode !== 'test') throw new ProblemError('route_not_found');
  const profile = input.sample ? await ports.storage.repository.profile(scope) : undefined;
  const bytes = input.sample ? sampleInvoice(profile?.profile.identity.vat_number, input.sdi_id) : Buffer.from(input.content_base64!, 'base64');
  if (bytes.length > MAX_EVIDENCE_BYTES) throw new ProblemError('payload_too_large');
  if (!bytes.length || (!input.sample && bytes.toString('base64') !== input.content_base64)) throw new ProblemError('validation_failed');
  const id = receivedId(input.sdi_id, scope.company);
  const hash = sha256(bytes);
  const mt = simulatedMetadata(input, hash);
  const { repository } = ports.storage;
  const existing = await repository.entity(scope, 'RIN', id);
  const repeat = async () => {
    const row = await source(ports, scope, id);
    if (row.sha256 !== hash || row.file_name !== input.file_name || row.simulation !== input.metadata ||
      (row.metadata?.sha256 ?? null) !== (mt ? sha256(mt) : null)) throw new ProblemError('received_file_conflict');
    return simulation.parse(row);
  };
  if (existing) return { created: false, data: await repeat() };
  const received_at = ports.now().toISOString();
  // Index only the isolated worker's bounded result. Even unsupported or unreadable test files remain reviewable.
  const lookup = ports.worker && await inspectSource(ports.worker, { xml_base64: bytes.toString('base64') },
    schemaSelection(todayInRome(new Date(received_at)), 'sandbox', 'FPR12', ports.now, 'it'))
    .then(summary => lookupFor(hash, summary.inspection)).catch(() => undefined);
  const record = simulation.parse({ object: 'received_invoice', id, sdi_id: input.sdi_id, livemode: false, file_name: input.file_name, sha256: hash, received_at });
  const put = async (value: Buffer) => {
    const sha = sha256(value);
    if (!ports.artifacts.putEvidence) throw unavailable();
    try { await ports.artifacts.putEvidence({ company: scope.company, livemode: false, sha256: sha }, value); }
    catch { throw unavailable(); }
    return { sha256: sha, bytes: value.length };
  };
  const [file, metadata] = await Promise.all([put(bytes), mt ? put(mt) : null]);
  const unit = repository.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  if (profile) unit.check(keys.profile(scope), when.eq('version', profile.version), 'profile');
  recordUsage(unit, scope, access.actor, 'inbound_received', id, received_at);
  unit.put({ ...keys.entity(scope, 'RIN', id), ...gsi1(scope, 'RIN', [received_at], id), tenant: stampOf(scope),
    ...record, file, metadata, simulation: input.metadata, ...(lookup && { lookup }), version: 1 }, { when: when.itemAbsent, label: 'delivery' });
  try {
    await unit.commit({ event: { type: 'received_invoice.created', object: record },
      audit: { action: 'received_invoice.simulate', target: id, details: { sdi_id: input.sdi_id, sha256: hash } } });
    return { created: true, data: record };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    if (!error.labels.includes('delivery')) throw new ProblemError('concurrent_modification');
    return { created: false, data: await repeat() };
  }
}
