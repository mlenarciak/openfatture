/** Read normalized handover evidence locally. No environment settings, writes, network clients or action flags. */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCodiceFiscale } from '@openfatture/domain';
import { childAt, childrenOf, hasTestModeMarker, located, MAX_INVOICE_FILE_BYTES, parseXml, textAt, validateXsd } from '@openfatture/fatturapa';
import { audit, handover, type RegisterRow, type XmlIssue } from './handover.js';

const MAX_MANIFEST_BYTES = 128 * 1024 * 1024;
const USAGE = 'Usage: node --import tsx scripts/migration/audit.ts MANIFEST.json [--xml-dir DIRECTORY]';

// Never open a URL, follow a terminal symlink, wait for a pipe or read unbounded input.
function readLocal(path: string, limit: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !stat.size || stat.size > limit) throw Error();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!read) break;
      offset += read;
    }
    if (offset !== stat.size) throw Error();
    return bytes.subarray(0, stat.size);
  } finally { closeSync(fd); }
}

export function readManifest(path: string) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readLocal(path, MAX_MANIFEST_BYTES));
  // JSON.parse silently overwrites duplicate fields (including escaped spellings). In valid JSON each
  // colon outside a string introduces exactly one property. Count those before comparing with the result.
  let quoted = false;
  let fields = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) { if (c === '\\') i++; }
    else if (c === ':') fields++;
    else if (c === '}' || c === ']') depth--;
    else if ((c === '{' || c === '[') && ++depth > 8) throw Error();
  }
  const input: unknown = JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) fields -= Object.keys(value).length;
    return value;
  });
  if (fields !== 0) throw Error();
  return input;
}

/** Check the exact archived XML bytes, never a reconstructed copy. The manifest cannot supply file paths. */
export function verifyDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw Error();
  return async (row: RegisterRow & { sha256: string }): Promise<XmlIssue | undefined> => {
    let bytes: Buffer;
    try {
      bytes = readLocal(join(path, row.sha256 + '.xml'), MAX_INVOICE_FILE_BYTES);
    } catch { return 'missing_xml'; }
    if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) return 'wrong_xml_hash';
    try {
      // Structural audit with the published, backward-compatible schema. No assertion about filing dates.
      if (!(await validateXsd(bytes, 'fatturapa-1.2.4')).valid) return 'invalid_xml';
      const root = await parseXml(bytes);
      const invoice = located(root);
      const bodies = childrenOf(invoice, 'FatturaElettronicaBody');
      const header = childAt(invoice, 'FatturaElettronicaHeader');
      const doc = childAt(bodies[0], 'DatiGenerali', 'DatiGeneraliDocumento');
      const emitter = textAt(header, 'SoggettoEmittente') ?? 'supplier';
      if (root.attributes?.versione !== 'FPR12' || textAt(header, 'DatiTrasmissione', 'FormatoTrasmissione') !== 'FPR12' ||
          bodies.length !== 1 || emitter === 'CC' || hasTestModeMarker(root) || childrenOf(invoice, 'Signature').length ||
          textAt(doc, 'Divisa') !== 'EUR' || textAt(header, 'CedentePrestatore', 'Sede', 'Nazione') !== 'IT' ||
          textAt(header, 'CessionarioCommittente', 'Sede', 'Nazione') !== 'IT') return 'unsupported_xml';
      const supplier = childAt(header, 'CedentePrestatore', 'DatiAnagrafici', 'IdFiscaleIVA');
      const buyer = childAt(header, 'CessionarioCommittente', 'DatiAnagrafici');
      const buyerVat = childAt(buyer, 'IdFiscaleIVA');
      if (textAt(supplier, 'IdPaese') !== 'IT' || textAt(supplier, 'IdCodice') !== row.supplier_vat ||
          (buyerVat && textAt(buyerVat, 'IdPaese') !== 'IT') || (textAt(buyerVat, 'IdCodice') ?? null) !== row.buyer_vat ||
          (!buyerVat && !isCodiceFiscale(textAt(buyer, 'CodiceFiscale'))) || emitter !== (row.emitter ?? 'supplier') ||
          textAt(doc, 'Numero') !== row.number || textAt(doc, 'Data') !== row.date || textAt(doc, 'TipoDocumento') !== row.type) {
        return 'xml_metadata_mismatch';
      }
      return undefined;
    } catch { return 'invalid_xml'; }
  };
}

export async function inspectHandover(args: string[], now?: Date) {
  if (!args[0] || args[0].startsWith('-') ||
      !(args.length === 1 || (args.length === 3 && args[1] === '--xml-dir' && args[2] && !args[2].startsWith('-')))) {
    return { exit: 2, report: { status: 'invalid', error: 'invalid_arguments', usage: USAGE } };
  }
  try {
    const parsed = handover.safeParse(readManifest(resolve(args[0])));
    if (!parsed.success) {
      // A validation message may contain the offending data. Give a side and row only, never raw values.
      const [side, index] = parsed.error.issues[0]?.path ?? [];
      const row = (side === 'register' || side === 'aruba') && typeof index === 'number' ? { [side]: index + 1 } : {};
      return { exit: 2, report: { status: 'invalid', error: 'invalid_manifest', ...row } };
    }
    const report = await audit(parsed.data, { now, verifyXml: args[2] ? verifyDirectory(resolve(args[2])) : undefined });
    return { exit: report.status === 'blocked' ? 1 : 0, report };
  } catch {
    // Includes parser and file system failures. Keep paths, account metadata and raw bytes out of logs.
    return { exit: 2, report: { status: 'invalid', error: 'unreadable_input' } };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { exit, report } = await inspectHandover(process.argv.slice(2));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exit;
}
