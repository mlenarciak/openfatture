/** Correlate PA TEST notifications with one specific accepted transmission. No portal result is inferred. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localName, parseXml, validateXsd, type XmlElement } from '@openfatture/fatturapa';
import { INBOX, type S3Reader } from './inbox.js';
import type { Journal } from './journal.js';
import { checkSignedPa, paName, privateSignedFile, sha256 } from './pa.js';
import { hasLateProcessingInstruction } from './soap.js';
import { TEST_ENDPOINT, TEST_ESITO_ENDPOINT } from './transport.js';

function requireMatch(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`PA TEST evidence mismatch (${what})`);
}

export function submission(journal: Journal, id: string) {
  requireMatch(/^[1-9]\d{0,11}$/.test(id), 'ID');
  const lines = journal.lines();
  const results = lines.filter(r => r.type === 'result' && r.identificativo_sdi === id);
  const r = results[0];
  requireMatch(results.length === 1 && r?.type === 'result' && r.outcome === 'accepted' && r.http_status === 200 && r.tls?.protocol === 'TLSv1.2', 'accepted invoice');
  const a = lines.find(row => row.type === 'attempt' && row.id === r.id);
  requireMatch(a?.type === 'attempt' && a.endpoint === TEST_ENDPOINT, 'TEST sender');
  const info = paName(a.file_name);
  requireMatch(a.scenario === info.scenario && a.recipient_code === info.recipient && /^[0-9a-f]{64}$/.test(a.sha256), 'signed sample');
  return { ...info, id, name: a.file_name, sha256: a.sha256 };
}
export type PaSubmission = ReturnType<typeof submission>;

export function rejectionPath(journal: Journal, invoice: PaSubmission, action: 'invalid' | 'accept') {
  return path.join(path.dirname(journal.file), `pa-${invoice.id}-${action}-SE.xml`);
}

/** A recorded outcome is a response to an EC, distinct from acceptance of the original invoice. */
export function recordedOutcome(journal: Journal, invoice: PaSubmission, action: 'invalid' | 'accept') {
  const name = outcomeName(invoice, action);
  const lines = journal.lines();
  const a = lines.find(x => x.type === 'attempt' && x.invoice_sdi === invoice.id && x.file_name === name);
  if (a?.type !== 'attempt' || a.endpoint !== TEST_ESITO_ENDPOINT || a.scenario !== 'pa-' + action) return;
  const results = lines.filter(x => x.type === 'result' && x.id === a.id);
  const r = results[0];
  if (results.length !== 1 || r?.type !== 'result' || r.http_status !== 200 || r.tls?.protocol !== 'TLSv1.2') return;
  if (action === 'invalid' && r.outcome === 'refused' && r.esito === 'ES00' && r.scarto === 'EN00' && r.scarto_sha256) {
    // The operator keeps the verified rejection next to the journal. Missing or changed evidence blocks the second send.
    try {
      if (sha256(privateSignedFile(rejectionPath(journal, invoice, action))) === r.scarto_sha256) return 'EN00';
    } catch { /* Incomplete evidence is reported as an unconfirmed attempt. */ }
  }
  if (action === 'accept' && r.outcome === 'accepted' && r.esito === 'ES01') return 'ES01';
}

export function outcomeName(invoice: PaSubmission, action: 'invalid' | 'accept') {
  if (invoice.scenario !== 'pa02') throw new Error('Only PA2 can receive a simulated PA response');
  return invoice.stem + (action === 'invalid' ? '_EC_001.xml' : '_EC_002.xml');
}

/** Annex B-1 §1.1 uses the invoice stem for both synchronous and asynchronous notices. */
export function receiptName(invoice: PaSubmission, name: string, type: string) {
  const prefix = invoice.stem + '_' + type + '_';
  return name.startsWith(prefix) && /^[A-Za-z0-9]{1,3}\.xml$/.test(name.slice(prefix.length));
}

export function field(root: XmlElement, name: string) {
  return root.children?.find(n => n.name === name)?.text?.trim();
}

/** The PA receipts schema requires XMLDSig on SdI notices. Schema matching alone does not authenticate a signature. */
export async function paMessage(xml: Buffer, kind: string, id: string, allowUnassigned = false) {
  requireMatch(!hasLateProcessingInstruction(xml) && (await validateXsd(xml, 'receipts-pa-1.1')).valid, 'PA message schema');
  const tree = await parseXml(xml);
  const value = field(tree, 'IdentificativoSdI') ?? '';
  requireMatch(localName(tree.name) === kind && /^\+?0*\d{1,12}$/.test(value), 'message type or identifier');
  requireMatch(BigInt(value).toString() === id || (allowUnassigned && BigInt(value) === 0n), 'related invoice');
  return tree;
}

export function unpackAttestation(archive: Buffer, name: string, invoice: PaSubmission) {
  requireMatch(invoice.scenario === 'pa04' && archive.length <= 5 * 1024 * 1024, 'attestation case or size');
  const helper = fileURLToPath(new URL('./pa-attestation.py', import.meta.url));
  const result = spawnSync('python3', ['-I', '-B', '-S', helper, invoice.name, name], { input: archive, maxBuffer: 2 * 1024 * 1024, timeout: 10_000 });
  requireMatch(!result.error && result.status === 0, 'AT archive or Python 3 unavailable');
  const data = JSON.parse(result.stdout.toString('utf8'));
  requireMatch(data.digest === invoice.sha256, 'archived invoice digest');
  return Buffer.from(data.receipt, 'base64');
}

const operations = {
  'RicezioneFatture/RiceviFatture': 'MT',
  'RicezioneFatture/NotificaDecorrenzaTermini': 'DT-PA',
  'TrasmissioneFatture/NotificaDecorrenzaTermini': 'DT-OE',
  'TrasmissioneFatture/RicevutaConsegna': 'RC',
  'TrasmissioneFatture/NotificaEsito': 'NE',
  'TrasmissioneFatture/NotificaScarto': 'NS',
  'TrasmissioneFatture/NotificaMancataConsegna': 'MC',
  'TrasmissioneFatture/AttestazioneTrasmissioneFattura': 'AT',
} as const;
type Event = typeof operations[keyof typeof operations];
interface Attachment { role: string; name: string; size: number; sha256: string }

export async function paCallbacks(reader: S3Reader, invoice: PaSubmission) {
  const events = new Set<Event>();
  let delivered: Buffer | undefined;
  const errors = new Set<string>();
  for (const { Key } of reader.list(INBOX.prefix)) {
    if (!Key.startsWith(INBOX.prefix) || !Key.endsWith('/manifest.json')) continue;
    const m = JSON.parse(reader.get(Key).toString('utf8'));
    // SOAP stores the numeric identifier as supplied. Compare by value but hash the original representation.
    if (typeof m.identificativoSdI !== 'string' || !/^\d{1,12}$/.test(m.identificativoSdI) || BigInt(m.identificativoSdI).toString() !== invoice.id) continue;
    const { service, operation, identificativoSdI, attachments } = m;
    const route = `${service}/${operation}`;
    const digest = sha256(Buffer.from(JSON.stringify({ service, operation, identificativoSdI, attachments })));
    const dir = `${INBOX.prefix}${route}/${digest}/`;
    requireMatch(m.environment === 'test' && m.schemaVersion === 1 && INBOX.prefix === `test/${m.providerContext}/` &&
      m.applicationProcessing === 'quarantined' && Key === dir + 'manifest.json' && Object.hasOwn(operations, route), 'TEST manifest identity');
    const event = operations[route as keyof typeof operations];
    requireMatch(!events.has(event) && Array.isArray(attachments) && attachments.length === (event === 'MT' ? 2 : 1), 'ambiguous callback');
    const read = (part: Attachment, role: string) => {
      requireMatch(part.role === role && /^[a-f0-9]{64}$/.test(part.sha256) && part.size > 0 && part.size <= 5 * 1024 * 1024, 'attachment metadata');
      const data = reader.get(`${dir}attachments/${role}-${part.sha256}.bin`);
      requireMatch(data.length === part.size && sha256(data) === part.sha256, 'attachment digest');
      return data;
    };
    const f: Attachment = attachments[0];
    const file = read(f, 'file');
    let message: XmlElement;
    if (event === 'MT') {
      requireMatch(f.name === invoice.name && f.sha256 === invoice.sha256, 'delivered signed invoice');
      requireMatch(receiptName(invoice, attachments[1].name, 'MT'), 'metadata file name');
      delivered = file;
      message = await paMessage(read(attachments[1], 'metadata'), 'MetadatiInvioFile', invoice.id);
      requireMatch(field(message, 'Formato') === 'FPA12' && field(message, 'CodiceDestinatario') === invoice.recipient, 'destination metadata');
    } else {
      if (event !== 'AT') requireMatch(receiptName(invoice, f.name, event.slice(0, 2)), 'receipt file name');
      const receipt = event === 'AT' ? unpackAttestation(file, f.name, invoice) : file;
      message = await paMessage(receipt, operation, invoice.id);
    }
    requireMatch(field(message, 'NomeFile') === invoice.name, 'original file name');
    if (event === 'RC' || event === 'AT') {
      const target = message.children?.find(n => n.name === 'Destinatario');
      requireMatch(target && field(target, 'Codice') === invoice.recipient, 'recipient');
    }
    if (event === 'AT') {
      const hash = field(message, 'HashFileOriginale') ?? '';
      requireMatch(hash.toLowerCase() === invoice.sha256 || hash === Buffer.from(invoice.sha256, 'hex').toString('base64'), 'attested digest');
    }
    if (event === 'NE') {
      const ec = message.children?.find(n => n.name === 'EsitoCommittente');
      requireMatch(ec && field(ec, 'Esito') === 'EC01' && BigInt(field(ec, 'IdentificativoSdI')!) === BigInt(invoice.id), 'PA outcome');
    }
    if (event === 'NS') {
      for (const item of message.children?.find(n => n.name === 'ListaErrori')?.children ?? []) {
        const code = field(item, 'Codice');
        if (code && /^[A-Z0-9]{1,5}$/.test(code)) errors.add(code);
      }
    }
    events.add(event);
  }
  return { events, errors: [...errors], delivered };
}

/** Before an EC, independently check the actual delivered CAdES, even with a matching journal and manifest. */
export async function verifyPaDelivery(invoice: PaSubmission, delivered: Buffer | undefined) {
  requireMatch(invoice.scenario === 'pa02' && delivered && sha256(delivered) === invoice.sha256, 'PA2 delivery');
  const actual = await checkSignedPa(invoice.name, delivered);
  requireMatch(!actual.selfSigned && actual.scenario === invoice.scenario && actual.recipient === invoice.recipient, 'PA2 signature or route');
}

export function paReport(journal: Journal, invoice: PaSubmission, observed: Awaited<ReturnType<typeof paCallbacks>>) {
  const { events, errors } = observed;
  const expected = invoice.scenario === 'pa02' ? ['MT', 'RC', 'EN00', 'ES01', 'NE'] :
    invoice.scenario === 'pa03' ? ['MT', 'RC', 'DT-PA', 'DT-OE'] : ['MC', 'AT'];
  const received: string[] = [...events];
  const unexpected = received.filter(e => !expected.includes(e));
  if (invoice.scenario === 'pa02') {
    for (const action of ['invalid', 'accept'] as const) {
      const code = recordedOutcome(journal, invoice, action);
      if (code) received.push(code);
      else if (journal.used(outcomeName(invoice, action))) unexpected.push('unconfirmed-' + action);
    }
  }
  const pending = expected.filter(e => !received.includes(e));
  return { case: invoice.scenario, id: invoice.id, received, pending, unexpected, errors, portal: 'unverified' };
}
