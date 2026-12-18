/** WSR02 followed by a valid whole-file response. One response pair on a dedicated TEST delivery only. */
import { el, serializeXml, validateXsd } from '@openfatture/fatturapa';
import type { Journal, ResultEntry } from './journal.js';
import { sha256 } from './pa.js';
import { field, outcomeName, paMessage, receiptName, recordedOutcome, type PaSubmission, type paCallbacks } from './pa-receipts.js';
import { buildNotificaEsito, parseEsitoResponse } from './soap.js';
import { postNotificaEsito, TransportError, type ClientTls, type PostOptions } from './transport.js';

const NS = 'http://www.fatturapa.gov.it/sdi/messaggi/v1.0';

export async function prepareOutcome(journal: Journal, invoice: PaSubmission, observed: Awaited<ReturnType<typeof paCallbacks>>, action: 'invalid' | 'accept') {
  const name = outcomeName(invoice, action);
  const { events } = observed;
  if (events.size !== 2 || !events.has('MT') || !events.has('RC')) throw new Error('Need the matching PA2 delivery and receipt with no later outcome or deadline');
  if (journal.used(name) || journal.used(outcomeName(invoice, 'accept'))) throw new Error('Response already attempted. Check Flussi before any further action.');
  if (action === 'accept' && recordedOutcome(journal, invoice, 'invalid') !== 'EN00') throw new Error('Check the WSR02 response first. Expected ES00 with EN00.');
  const content = await outcomeXml(invoice.id, action);
  return { action, name, content, invoice, call: buildNotificaEsito(invoice.id, name, content) };
}

/** The only deliberate schema error is EC00 in WSR02. */
export async function outcomeXml(id: string, action: 'invalid' | 'accept') {
  const xml = (code: 'EC00' | 'EC01') => Buffer.from(serializeXml(el('m:NotificaEsitoCommittente', [
    el('IdentificativoSdI', id), el('Esito', code),
  ], { 'xmlns:m': NS, versione: '1.0' })));
  const valid = xml('EC01');
  if (!(await validateXsd(valid, 'receipts-pa-1.1')).valid) throw new Error('Invalid base outcome XML');
  const content = action === 'invalid' ? xml('EC00') : valid;
  if (action === 'invalid') {
    const report = await validateXsd(content, 'receipts-pa-1.1');
    if (report.valid || report.issues.length !== 1 || report.issues[0]?.reason !== 'enumeration') throw new Error('Expected only the WSR02 outcome code violation');
  }
  return content;
}

type Prepared = Awaited<ReturnType<typeof prepareOutcome>>;
interface Response { result: ResultEntry; rejection?: Buffer }

export async function transmitOutcome(tls: ClientTls, prepared: Prepared, options?: PostOptions): Promise<Response> {
  let answer;
  try { answer = await postNotificaEsito(tls, prepared.call, options); } catch (error) {
    return { result: { outcome: error instanceof TransportError && !error.sent ? 'not_sent' : 'unknown' } };
  }
  const base = { http_status: answer.status, tls: { protocol: answer.tls.protocol, cipher: answer.tls.cipher, peer: answer.tls.peer, peer_sha256: answer.tls.peerSha256 } };
  if (answer.status !== 200) return { result: { ...base, outcome: 'http_error' } };
  try {
    const parsed = await parseEsitoResponse(answer.contentType, answer.body);
    const esito = parsed.esito;
    if (parsed.esito !== 'ES00') return { result: { ...base, outcome: esito === 'ES01' ? 'accepted' : 'refused', esito } };
    const { invoice } = prepared;
    if (!receiptName(invoice, parsed.name, 'SE')) throw new Error('Unrelated receipt');
    // Under section 1.6 of Annex B-1 the ID can be 0 if SdI cannot associate a malformed EC. Only WSR02 permits this.
    const tree = await paMessage(parsed.receipt, 'ScartoEsitoCommittente', invoice.id, prepared.action === 'invalid');
    const scarto = field(tree, 'Scarto');
    if (scarto !== 'EN00' && scarto !== 'EN01') throw new Error('Unknown Scarto');
    return { result: { ...base, outcome: 'refused', esito, scarto, scarto_sha256: sha256(parsed.receipt) }, rejection: parsed.receipt };
  } catch {
    return { result: { ...base, outcome: 'unknown', error: 'Unconfirmed PA response. Check Flussi.' } };
  }
}
