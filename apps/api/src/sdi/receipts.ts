import { createHash } from 'node:crypto';
import { z } from 'zod';
import { childAt, childrenOf, hasTestModeMarker, isSdiErrorCode, localName, located, parseFileName, parseXml, textAt, validateXsd } from '@openfatture/fatturapa';
import { sdiError, type ArtifactRef, type SdiError, type SdiMessage } from '@openfatture/providers';
import { civilDateSchema } from '@openfatture/domain';
import { parsePeerPins, peerPinActive, splitPeerPinList } from '../../../sdi-gateway/src/peer-pins.js';
import { lookupFor } from '../repo/purchase-index.js';
import type { Incoming, SdiLedger } from '../repo/sdi-direct.js';
import { reconcile, type ArchiveOutcome } from './reconcile.js';
import { hasLateProcessingInstruction } from './soap.js';
import { validDirectXml } from './schema.js';

/** Read only the already verified XML tree. Route by the verified buyer exactly as before. */
function directory(document: Parameters<typeof located>[0], digest: string) {
  const root = located(document);
  const seller = childAt(root, 'FatturaElettronicaHeader', 'CedentePrestatore', 'DatiAnagrafici');
  const party = childAt(seller, 'Anagrafica');
  const vat = childAt(seller, 'IdFiscaleIVA');
  const bodies = childrenOf(root, 'FatturaElettronicaBody');
  return lookupFor(digest, {
    supplier: { vat_country: textAt(vat, 'IdPaese') ?? null, vat_number: textAt(vat, 'IdCodice') ?? null,
      name: textAt(party, 'Denominazione') ?? ([textAt(party, 'Nome'), textAt(party, 'Cognome')].filter(Boolean).join(' ').slice(0, 160) || null) },
    body_count: bodies.length,
    bodies: bodies.slice(0, 50).map((body, offset) => {
      const row = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
      return { index: offset + 1, number: textAt(row, 'Numero') ?? null, date: textAt(row, 'Data') ?? null,
        document_type: textAt(row, 'TipoDocumento') ?? null, currency: textAt(row, 'Divisa') ?? null,
        document_total: textAt(row, 'ImportoTotaleDocumento') ?? null };
    }),
  });
}

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const attachment = z.strictObject({
  role: z.enum(['file', 'metadata']), name: z.string().regex(/^[A-Za-z0-9_]{5,48}\.xml(?:\.p7m)?$/i),
  sha256: hex, size: z.int().positive().max(5 * 1024 * 1024),
});
const manifest = z.strictObject({
  schemaVersion: z.literal(2), environment: z.literal('prod'), providerContext: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  service: z.enum(['RicezioneFatture', 'TrasmissioneFatture']), operation: z.string().regex(/^[A-Za-z]{1,50}$/),
  identificativoSdI: z.string().regex(/^[1-9]\d{0,11}$/), attachments: z.array(attachment).min(1).max(2),
  peerSha256: hex, receivedAt: z.iso.datetime(),
});
export const receiptRequest = z.strictObject({ key: z.string().max(256) });
export interface InboxPorts {
  readonly archiveIncoming?: Parameters<SdiLedger['receive']>[1];
  readonly archiveOutcome?: ArchiveOutcome;
  readonly providerContext: string;
  readonly pins: string;
  readonly recipientCode?: string;
  readonly read: (key: string, limit: number) => Promise<Buffer>;
  readonly verify: (bytes: Buffer, receivedAt: string) => Promise<boolean>;
}
const operations = {
  RicevutaConsegna: ['RC', 'RicevutaConsegna'],
  NotificaMancataConsegna: ['MC', 'RicevutaImpossibilitaRecapito'],
  NotificaScarto: ['NS', 'RicevutaScarto'],
} as const;
const guard = (condition: unknown, reason: string) => { if (!condition) throw new Error(reason); };
const normalizedId = (id: string | undefined) => id && /^\+?0*\d{1,12}$/.test(id) ? BigInt(id).toString() : '';
function rejection(code: string | undefined): SdiError {
  if (!code || !/^[0-9]{5}$/.test(code)) throw new Error('Invalid rejection code');
  return isSdiErrorCode(code) ? sdiError(code, 'validator') :
    { code, description: code, origin: 'validator', summary: { it: code, en: code }, hint: { it: '', en: '' } };
}
interface Part { name: string; ref: ArtifactRef; bytes: Buffer }
type Delivery = { kind: 'receipt'; fileName: string; hash: string; message: SdiMessage; receivedAt: string } | { kind: 'incoming'; invoice: Incoming };

/** Read only objects implied by the canonical digest. Neither queue nor manifest may nominate arbitrary S3 keys. */
export async function inspectDelivery(key: string, ports: InboxPorts, now = new Date()): Promise<Delivery> {
  const match = /^prod\/([A-Za-z0-9_-]{1,80})\/(RicezioneFatture|TrasmissioneFatture)\/([A-Za-z]{1,50})\/([a-f0-9]{64})\/manifest\.json$/.exec(key);
  if (!match || match[1] !== ports.providerContext) throw new Error('Invalid production manifest path');
  const bytes = await ports.read(key, 65536);
  guard(bytes.length <= 65536, 'Oversized manifest');
  const m = manifest.parse(JSON.parse(bytes.toString('utf8')));
  const { service, operation, identificativoSdI: sdiId, attachments, receivedAt } = m;
  guard(m.providerContext === ports.providerContext && service === match[2] && operation === match[3] &&
    hash(JSON.stringify({ service, operation, identificativoSdI: sdiId, attachments })) === match[4], 'Invalid manifest identity');
  const pins = parsePeerPins(splitPeerPinList(ports.pins), 'SDI_PROD_PEER_SHA256');
  const at = Date.parse(receivedAt);
  guard(at <= now.getTime() + 120000 && pins.some(pin => pin.sha256 === m.peerSha256 && peerPinActive(pin, at)), 'Untrusted archived peer');
  const incoming = service === 'RicezioneFatture' && operation === 'RiceviFatture';
  guard(incoming || (service === 'TrasmissioneFatture' && Object.hasOwn(operations, operation)), 'Unsupported SdI operation');
  guard(attachments[0]?.role === 'file' && (incoming ? attachments[1]?.role === 'metadata' : attachments.length === 1), 'Invalid attachment roles');
  const part = async (item: z.infer<typeof attachment>): Promise<Part> => {
    const limit = item.role === 'metadata' ? 1024 * 1024 : incoming ? 5 * 1024 * 1024 : 4_000_000;
    guard(item.size <= limit, 'Oversized part');
    const object = key.slice(0, -'manifest.json'.length) + 'attachments/' + item.role + '-' + item.sha256 + '.bin';
    const body = await ports.read(object, limit);
    guard(body.length === item.size && hash(body) === item.sha256, 'Attachment integrity failure');
    return { name: item.name, bytes: body, ref: { key: object, sha256: item.sha256, bytes: item.size, content_type: 'application/xml' } };
  };
  const file = await part(attachments[0]!);
  const control = incoming ? await part(attachments[1]!) : file;
  guard(!hasLateProcessingInstruction(control.bytes) && (await validateXsd(control.bytes, 'receipts-b2b-1.0')).valid, 'Invalid B2B message schema');
  const root = await parseXml(control.bytes);
  const doc = located(root);
  const fileName = textAt(doc, 'NomeFile') ?? '';
  const digest = textAt(doc, 'Hash')?.toLowerCase() ?? '';
  guard(normalizedId(textAt(doc, 'IdentificativoSdI')) === sdiId && /^[a-f0-9]{64}$/.test(digest), 'Inconsistent SdI metadata');
  const parsed = parseFileName(fileName);
  guard(parsed.valid && parsed.extension === 'xml', 'Unsupported document container');
  const stem = fileName.slice(0, -4);
  if (incoming) {
    guard(localName(root.name) === 'FileMetadati' && control.name.startsWith(stem + '_') && /_MT_\d{3}\.xml$/.test(control.name) &&
      control.name.length === stem.length + 11 && fileName === file.name && digest === file.ref.sha256 && textAt(doc, 'Formato') === 'FPR12', 'Invalid incoming delivery');
    guard(ports.recipientCode && /^[A-Z0-9]{7}$/.test(ports.recipientCode) && !['0000000', 'XXXXXXX'].includes(ports.recipientCode) &&
      textAt(doc, 'CodiceDestinatario') === ports.recipientCode, 'Unverified channel code');
    guard(!hasLateProcessingInstruction(file.bytes) && await validDirectXml(file.bytes, new Date(receivedAt), 'incoming'), 'Invalid incoming XML');
    const invoice = await parseXml(file.bytes);
    guard(invoice.attributes?.versione === 'FPR12' && !hasTestModeMarker(invoice), 'Unsupported incoming invoice');
    const buyer = childAt(located(invoice), 'FatturaElettronicaHeader', 'CessionarioCommittente', 'DatiAnagrafici', 'IdFiscaleIVA');
    const vat = textAt(buyer, 'IdCodice') ?? '';
    guard(textAt(buyer, 'IdPaese') === 'IT' && /^\d{11}$/.test(vat), 'Unroutable buyer VAT');
    // Discovery is optional. A display field must never prevent an otherwise valid receipt.
    let lookup;
    try { lookup = directory(invoice, digest); } catch { lookup = undefined; }
    return { kind: 'incoming', invoice: { vat, sdiId, receivedAt, fileName, file: file.ref, metadata: control.ref,
      ...(lookup && { lookup }) } };
  }
  const [type, name] = operations[operation as keyof typeof operations];
  guard(localName(root.name) === name && control.name.startsWith(stem + '_' + type + '_') && control.name.length === stem.length + 11 &&
    /\d{3}\.xml$/.test(control.name), 'Wrong receipt operation or filename');
  guard(await ports.verify(control.bytes, receivedAt), 'Unverified receipt');
  const message = { type, sdi_id: sdiId, file_name: file.name, hash: digest, xml: control.ref };
  const base = { kind: 'receipt' as const, fileName, hash: digest, receivedAt };
  if (type === 'RC') {
    const delivered = textAt(doc, 'DataOraConsegna') ?? '';
    guard(/(?:Z|[+-]\d{2}:\d{2})$/.test(delivered), 'Unzoned delivery time');
    return { ...base, message: { ...message, delivered_at: new Date(delivered).toISOString() } };
  }
  if (type === 'MC') return { ...base, message: { ...message, available_at: civilDateSchema.parse(textAt(doc, 'DataMessaADisposizione')) } };
  const errors = childrenOf(childAt(doc, 'ListaErrori'), 'Errore').map(e => rejection(textAt(e, 'Codice')));
  guard(errors.length > 0 && errors.length <= 200, 'Invalid rejection list');
  return { ...base, message: { ...message, errors } };
}

export async function consumeReceipt(ledger: SdiLedger, key: string, ports: InboxPorts) {
  const delivery = await inspectDelivery(key, ports);
  return delivery.kind === 'incoming' ? ledger.receive(delivery.invoice, ports.archiveIncoming) : reconcile(ledger, delivery.fileName, delivery.hash, delivery, new Date(), ports.archiveOutcome);
}
