/**
 * Read-only view of what the SdI TEST receiver stored (apps/sdi-gateway): one row per completed delivery, from its
 * manifest (`test/<context>/<service>/<operation>/<digest>/manifest.json`). Uses `s3api list-objects-v2` and
 * `s3 cp … -` (GetObject) through the AWS CLI with the caller's credentials; it never writes.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseXml, type XmlElement } from '@openfatture/fatturapa';
import { printable } from './soap.js';

export const INBOX = Object.freeze({ bucket: 'openfatture-prod-sditest-inboxa8e05dc3-ibbvxzjmzzqn', prefix: 'test/dlt-viaggi/', region: 'eu-south-1' });
/** What each stored operation is, in the portal's words, and the mandatory test it evidences. */
export const MESSAGE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  'RicezioneFatture/RiceviFatture': 'Fattura ricevuta (WSR01)',
  'RicezioneFatture/NotificaDecorrenzaTermini': 'DT decorrenza termini (ricezione)',
  'TrasmissioneFatture/RicevutaConsegna': 'RC ricevuta di consegna (WST02)',
  'TrasmissioneFatture/NotificaMancataConsegna': 'MC impossibilità di recapito (WST04)',
  'TrasmissioneFatture/NotificaScarto': 'NS ricevuta di scarto (WST01)',
  'TrasmissioneFatture/NotificaEsito': 'NE notifica esito',
  'TrasmissioneFatture/NotificaDecorrenzaTermini': 'DT decorrenza termini',
  'TrasmissioneFatture/AttestazioneTrasmissioneFattura': 'AT attestazione di trasmissione',
});

export interface S3Reader { list(prefix: string): Array<{ Key: string; LastModified: string }>; get(key: string): Buffer }

/** `bin`: the AWS CLI on PATH, or an absolute path in OPENFATTURE_AWS_CLI (for a CLI outside PATH). */
export function awsS3Reader(options: { bucket: string; region: string; profile?: string }, bin = process.env.OPENFATTURE_AWS_CLI || 'aws'): S3Reader {
  if (bin !== 'aws' && !path.isAbsolute(bin)) throw new Error('OPENFATTURE_AWS_CLI must be an absolute path to the AWS CLI');
  const common = ['--region', options.region, ...(options.profile ? ['--profile', options.profile] : [])];
  const run = (args: string[]) => execFileSync(bin, [...args, ...common], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return {
    list: prefix => (JSON.parse(run(['s3api', 'list-objects-v2', '--bucket', options.bucket, '--prefix', prefix, '--output', 'json']).toString('utf8') || '{}').Contents ?? []),
    get: key => run(['s3', 'cp', `s3://${options.bucket}/${key}`, '-']),
  };
}

export interface InboxRow {
  readonly time: string; readonly message: string; readonly service: string; readonly operation: string; readonly identificativoSdI: string;
  readonly files: string[]; readonly invoice?: string; readonly errors?: string[];
}
interface Manifest { service: string; operation: string; identificativoSdI: string; attachments: Array<{ role: string; name: string; sha256: string }> }

const local = (node: XmlElement) => node.name.slice(node.name.indexOf(':') + 1);
/** Receipt text reaches a terminal: only nomeFile_Type names and short alphanumeric codes are shown as received. */
const nomeFile = (value: string | undefined) => (value === undefined ? undefined : /^[A-Za-z0-9_.]{9,50}$/.test(value.trim()) ? value.trim() : '(invalid name)');
const codice = (value: string | undefined) => (value !== undefined && /^[0-9A-Za-z]{1,10}$/.test(value.trim()) ? value.trim() : '(invalid code)');
const all = (node: XmlElement, name: string): XmlElement[] => [...(local(node) === name ? [node] : []), ...(node.children ?? []).flatMap(child => all(child, name))];

/** Lists completed deliveries (newest first) and counts the incomplete ones (stored parts, no manifest, never acknowledged). */
export async function readInbox(reader: S3Reader, options: { prefix: string; since?: string; details?: boolean }): Promise<{ rows: InboxRow[]; incomplete: number }> {
  const objects = reader.list(options.prefix);
  const groups = new Map<string, { manifest?: { Key: string; LastModified: string } }>();
  for (const object of objects) {
    const match = /^(.*\/(?:RicezioneFatture|TrasmissioneFatture)\/[A-Za-z]+\/[0-9a-f]{64})\/(.+)$/.exec(object.Key);
    if (!match) continue;
    const group = groups.get(match[1]!) ?? {};
    if (match[2] === 'manifest.json') group.manifest = object;
    groups.set(match[1]!, group);
  }
  const rows: InboxRow[] = [];
  let incomplete = 0;
  for (const [prefix, group] of groups) {
    if (!group.manifest) { incomplete++; continue; }
    const time = new Date(group.manifest.LastModified).toISOString();
    if (options.since && time < options.since) continue;
    const manifest = JSON.parse(reader.get(group.manifest.Key).toString('utf8')) as Manifest;
    const key = `${manifest.service}/${manifest.operation}`;
    const row: InboxRow = {
      time, message: printable(MESSAGE_TYPES[key] ?? key), service: printable(String(manifest.service)), operation: printable(String(manifest.operation)),
      identificativoSdI: printable(String(manifest.identificativoSdI)), files: manifest.attachments.map(attachment => printable(String(attachment.name))),
    };
    const file = manifest.attachments.find(attachment => attachment.role === 'file');
    // PA attestations are ZIPs. The PA status command checks the enclosed original and receipt together.
    if (options.details && manifest.service === 'TrasmissioneFatture' && manifest.operation !== 'AttestazioneTrasmissioneFattura' && file) {
      // The receipt names the invoice it answers (NomeFile) and, for a scarto, the SdI error codes.
      try {
        const receipt = await parseXml(reader.get(`${prefix}/attachments/file-${file.sha256}.bin`));
        const invoice = nomeFile((receipt.children ?? []).find(child => local(child) === 'NomeFile')?.text);
        const errors = all(receipt, 'Errore').map(error => codice((error.children ?? []).find(child => local(child) === 'Codice')?.text));
        Object.assign(row, invoice ? { invoice } : {}, errors.length ? { errors } : {});
      } catch { Object.assign(row, { errors: ['(receipt unreadable)'] }); }
    }
    rows.push(row);
  }
  rows.sort((a, b) => b.time.localeCompare(a.time));
  return { rows, incomplete };
}
