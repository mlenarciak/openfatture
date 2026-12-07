/**
 * The sandbox's SdI receipts (plan §2.2): B2B `MessaggiFatturaTypes_v1.0` files, schema-valid, with the **Hash**
 * (SHA-256 of the file as transmitted), Europe/Rome timestamps, and identifiers derived from the attempt, so
 * snapshot tests stay stable.
 *
 * - `IdentificativoSdI`: 12 digits from SHA-256 of `invoiceId:attempt` (also a valid PA `IdentificativoSdI`).
 * - File names: the invoice file name without its extension, `_RC_`, `_NS_` or `_MC_`, and a 3-character
 *   progressive (`IT…_a1B2c_RC_001.xml`) [SdI 1.8.5 All. B-1 §1.1; R:fatturapa-sdi-rules §8.1].
 * - The schema requires a `ds:Signature`. SdI signs its receipts; the sandbox cannot, so it writes a structurally
 *   valid placeholder with the signature method `urn:openfatture:sandbox:unsigned` and empty values, which no
 *   verifier accepts, and says so in `Note` (IT and EN). A sandbox receipt is never evidence of anything:
 *   `isSandboxReceipt` recognises one, and live receipt import (PR-23, PR-43) must refuse it.
 * - `Descrizione` is SdI's description, the detail and the FatturaPA path; `Suggerimento` is the Italian hint.
 */
import { el, serializeXml, sha256Hex, type XmlElement } from '@openfatture/fatturapa';
import type { SdiError } from '../contract.js';

export const MESSAGGI_B2B_NAMESPACE = 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0';
const XMLDSIG = 'http://www.w3.org/2000/09/xmldsig#';
export const SANDBOX_SIGNATURE_METHOD = 'urn:openfatture:sandbox:unsigned';
export const SANDBOX_RECEIPT_NOTE = 'Ricevuta simulata dalla sandbox di OpenFatture: non è firmata dallo SdI e non ha valore fiscale. / Simulated by the OpenFatture sandbox: not signed by SdI, no fiscal value.';

const SANDBOX_MARKS = [new RegExp(`Algorithm\\s*=\\s*["']${SANDBOX_SIGNATURE_METHOD}["']`), /sandbox di OpenFatture|OpenFatture sandbox/];

/**
 * True for a receipt that carries the sandbox's signature method or its Note: live receipt import refuses it. A refusal
 * heuristic only, erring on the side of refusing; a live receipt must also carry SdI's valid signature (PR-23).
 */
export function isSandboxReceipt(xml: string | Uint8Array): boolean {
  const text = typeof xml === 'string' ? xml : new TextDecoder().decode(xml);
  return SANDBOX_MARKS.some(mark => mark.test(text));
}

const ROME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** An `xsd:dateTime` in Europe/Rome with its offset: `2026-12-02T10:15:30.000+01:00`. */
export function romeDateTime(instant: Date): string {
  const parts = ROME.formatToParts(instant);
  const part = (type: string) => parts.find(entry => entry.type === type)!.value;
  const local = `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
  const offset = Math.round((Date.parse(`${local}Z`) - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
  const sign = offset < 0 ? '-' : '+';
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
  return `${local}.${String(instant.getUTCMilliseconds()).padStart(3, '0')}${sign}${hours}:${String(Math.abs(offset) % 60).padStart(2, '0')}`;
}

/** The deterministic IdSdI of an attempt: 12 digits, never starting with 0. */
export async function sandboxSdiId(invoiceId: string, attempt: number): Promise<string> {
  const hex = await sha256Hex(new TextEncoder().encode(`${invoiceId}:${attempt}`));
  return String(100_000_000_000n + (BigInt(`0x${hex.slice(0, 16)}`) % 900_000_000_000n));
}

export type ReceiptType = 'RC' | 'NS' | 'MC';

export function receiptFileName(invoiceFileName: string, type: ReceiptType, sequence = 1): string {
  const stem = invoiceFileName.replace(/\.(xml\.p7m|xml|zip)$/i, '');
  return `${stem}_${type}_${String(sequence).padStart(3, '0')}.xml`;
}

export interface ReceiptInput {
  readonly type: ReceiptType;
  readonly sdi_id: string;
  readonly invoice_file_name: string;
  /** SHA-256 (hex) of the invoice file as transmitted. */
  readonly hash: string;
  readonly received_at: Date;
  /** RC: DataOraConsegna; MC: the day it becomes available (DataMessaADisposizione, Europe/Rome). */
  readonly outcome_at: Date;
  /** RC: the CodiceDestinatario. */
  readonly recipient_code?: string;
  /** NS: the errors, 1 to 200. */
  readonly errors?: readonly SdiError[];
  readonly sequence?: number;
}

const placeholderSignature = (): XmlElement => el('ds:Signature', [
  el('ds:SignedInfo', [
    el('ds:CanonicalizationMethod', [], { Algorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#' }),
    el('ds:SignatureMethod', [], { Algorithm: SANDBOX_SIGNATURE_METHOD }),
    el('ds:Reference', [el('ds:DigestMethod', [], { Algorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' }), el('ds:DigestValue', '')], { URI: '' }),
  ]),
  el('ds:SignatureValue', ''),
]);

const ROOT: Readonly<Record<ReceiptType, string>> = { RC: 'RicevutaConsegna', NS: 'RicevutaScarto', MC: 'RicevutaImpossibilitaRecapito' };
const TYPE_DIGIT: Readonly<Record<ReceiptType, string>> = { RC: '1', NS: '2', MC: '3' };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
/** A receipt's `Descrizione`: SdI's description, then the detail and the FatturaPA path when known (never a value of the file). */
export const descrizione = (error: SdiError): string => [error.description, error.detail?.it, error.fatturapa_path].filter(Boolean).join(' - ');

/** A schema-valid B2B receipt (MessaggiFatturaTypes v1.0) and its file name. */
export function buildReceipt(input: ReceiptInput): { readonly file_name: string; readonly xml: string } {
  const sequence = input.sequence ?? 1;
  if (input.type === 'NS' && !(input.errors && input.errors.length >= 1 && input.errors.length <= 200)) throw new RangeError('A rejection carries 1 to 200 errors');
  const head = [el('IdentificativoSdI', input.sdi_id), el('NomeFile', input.invoice_file_name), el('Hash', input.hash), el('DataOraRicezione', romeDateTime(input.received_at))];
  const body = input.type === 'RC'
    ? [el('DataOraConsegna', romeDateTime(input.outcome_at)), el('Destinatario', [el('Codice', /^[A-Z0-9]{6,7}$/.test(input.recipient_code ?? '') ? input.recipient_code! : '0000000')])]
    : input.type === 'NS'
      ? [el('ListaErrori', input.errors!.map(error => el('Errore', [el('Codice', error.code), el('Descrizione', clip(descrizione(error), 1000)), el('Suggerimento', clip(error.hint.it, 2000))])))]
      : [el('DataMessaADisposizione', romeDateTime(input.outcome_at).slice(0, 10))];
  const tail = [el('MessageId', `${input.sdi_id}${TYPE_DIGIT[input.type]}${String(sequence).padStart(2, '0')}`), el('Note', SANDBOX_RECEIPT_NOTE), placeholderSignature()];
  const root = el(`ns3:${ROOT[input.type]}`, [...head, ...body, ...tail], { 'xmlns:ns3': MESSAGGI_B2B_NAMESPACE, 'xmlns:ds': XMLDSIG, versione: '1.0' });
  return { file_name: receiptFileName(input.invoice_file_name, input.type, sequence), xml: serializeXml(root) };
}
