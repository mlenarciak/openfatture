/** Offline, one company and one invoice year. The result is a review aid, never a dispatch list. */
import { civilDateSchema, isPartitaIva, todayInRome, type CivilDate } from '@openfatture/domain';
import { z } from 'zod';

const vat = z.string().regex(/^\d{11}$/).refine(isPartitaIva);
// Invoice creation caps client_reference_id at 128 characters, including the table and colon.
const source = z.strictObject({
  table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,125}$/),
}).refine(row => sourceId(row).length <= 128);

/** An order can produce multiple invoices. Only the document table and its primary key identify the source. */
export function sourceId(row: { table: string; id: string }) {
  return row.table + ':' + row.id;
}

// The normalized format represents one ordinary domestic XML body. An exception on either side is a hold.
const common = {
  direction: z.enum(['outbound', 'inbound']),
  supplier_vat: vat,
  buyer_vat: vat.nullable(),
  type: z.string().regex(/^TD\d{2}$/),
  number: z.string().min(1).max(20).regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/).nullable(),
  date: civilDateSchema,
  sdi_id: z.string().regex(/^[1-9]\d{0,11}$/).nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  container: z.enum(['xml', 'signed_xml', 'p7m', 'zip', 'unknown']).optional(),
  format: z.enum(['FPR12', 'FPA12', 'FSM10', 'unknown']).optional(),
  emitter: z.enum(['supplier', 'TZ', 'CC', 'unknown']).optional(),
  body_count: z.int().positive().optional(),
};
const record = z.strictObject({
  ...common, source,
  state: z.enum(['issued', 'recorded', 'pending', 'draft', 'rejected', 'unknown', 'manual']),
});
const provider = z.strictObject({
  ...common,
  status: z.enum(['Presa in carico', 'Errore elaborazione', 'Inviata', 'Scartata', 'Non consegnata',
    'Recapito impossibile', 'Consegnata', 'Accettata', 'Rifiutata', 'Decorrenza termini', 'received', 'unknown']),
  outcome: z.enum(['RC', 'MC', 'NS', 'received', 'unknown']),
});
export const handover = z.strictObject({
  version: z.literal(1), company_vat: vat, year: z.int().min(2000).max(2999),
  numbering: z.enum(['annual', 'continuous']),
  complete: z.strictObject({ register: z.boolean(), aruba: z.boolean() }),
  register: z.array(record), aruba: z.array(provider),
});
export type Handover = z.output<typeof handover>;
export type RegisterRow = z.output<typeof record>;
type ArubaRow = z.output<typeof provider>;
type Document = RegisterRow | ArubaRow;
type Side = 'register' | 'aruba';

export type XmlIssue = 'missing_xml' | 'wrong_xml_hash' | 'invalid_xml' | 'unsupported_xml' | 'xml_metadata_mismatch';
type IssueCode = XmlIssue | 'incomplete_export' | 'empty_export' | 'continuous_numbering' | 'wrong_company'
  | 'unsupported_document' | 'wrong_year' | 'future_date' | 'missing_evidence' | 'duplicate_source'
  | 'duplicate_number' | 'duplicate_sdi_id' | 'duplicate_xml' | 'register_not_final' | 'unresolved_outcome'
  | 'missing_register' | 'missing_aruba' | 'document_mismatch' | 'sdi_id_mismatch' | 'hash_mismatch'
  | 'unsupported_number' | 'sequence_gap' | 'date_regression' | 'sequence_exhausted';
type Issue = { code: IssueCode; register?: number; aruba?: number };
interface Opening {
  code: string;
  year: number;
  next_invoice_number: number;
  last_date: CivilDate;
  format: '{seq}/{code}' | '{seq}';
}
interface Options {
  now?: Date;
  /** A plain positive integer explicitly identifies the default, unsuffixed annual FV book. */
  allowDefaultSeries?: boolean;
  verifyXml?: (row: RegisterRow & { sha256: string }) => Promise<XmlIssue | undefined>;
}

// Never infer a final outcome from an operator's local "approved" flag or the provider's label alone.
function outcome(row: ArubaRow) {
  if (row.direction === 'inbound') return row.status === 'received' && row.outcome === 'received' ? 'received' : undefined;
  if (row.status === 'Consegnata' && row.outcome === 'RC') return 'delivered';
  if ((row.status === 'Non consegnata' || row.status === 'Recapito impossibile') && row.outcome === 'MC') return 'missed_delivery';
  return undefined;
}

function identity(row: Document) {
  return JSON.stringify([row.direction, row.supplier_vat, row.number]);
}

const LIMIT = 100;
export async function audit(input: Handover, options: Options = {}) {
  const today = todayInRome(options.now);
  const historical = input.year < Number(today.slice(0, 4));
  const issues: Issue[] = [];
  const by_reason: Partial<Record<IssueCode, number>> = {};
  const counts = {
    register: input.register.length, aruba: input.aruba.length, delivered: 0, missed_delivery: 0, received: 0,
    xml_verified: 0, blockers: 0,
  };
  function block(code: IssueCode, position: Omit<Issue, 'code'> = {}) {
    counts.blockers++;
    by_reason[code] = (by_reason[code] ?? 0) + 1;
    if (issues.length < LIMIT) issues.push({ code, ...position });
  }
  if (!input.complete.register || !input.complete.aruba) block('incomplete_export');
  if (!input.register.length && !input.aruba.length) block('empty_export');
  if (input.numbering !== 'annual') block('continuous_numbering');

  // Inspect *every* attempt before pairing. A later receipt cannot make an earlier ambiguous upload disappear.
  function index(side: Side) {
    const byId = new Map<string, number>();
    const byNumber = new Map<string, number>();
    const hashes = new Map<string, number>();
    const sources = new Map<string, number>();
    const invalid = new Set<number>();
    input[side].forEach((row, i) => {
      const hold = (code: IssueCode) => { invalid.add(i); block(code, { [side]: i + 1 }); };
      const own = row.direction === 'outbound' ? row.supplier_vat : row.buyer_vat;
      if (own !== input.company_vat || row.buyer_vat === row.supplier_vat) hold('wrong_company');
      if (!['TD01', 'TD02', 'TD04'].includes(row.type) || (row.container ?? 'xml') !== 'xml' ||
          (row.format ?? 'FPR12') !== 'FPR12' || (row.body_count ?? 1) !== 1 ||
          row.emitter === 'CC' || row.emitter === 'unknown') hold('unsupported_document');
      if (Number(row.date.slice(0, 4)) !== input.year) hold('wrong_year');
      if (row.date > today) hold('future_date');
      if (!row.sdi_id || !row.sha256 || !row.number) hold('missing_evidence');
      const unique = (map: Map<string, number>, key: string, code: IssueCode) => {
        const previous = map.get(key);
        if (previous === undefined) map.set(key, i);
        else { invalid.add(previous); hold(code); }
      };
      if (row.sdi_id) unique(byId, row.sdi_id, 'duplicate_sdi_id');
      if (row.sha256) unique(hashes, row.sha256, 'duplicate_xml');
      if (row.number) unique(byNumber, identity(row), 'duplicate_number');
      if ('source' in row) {
        unique(sources, sourceId(row.source), 'duplicate_source');
        if (row.state !== (row.direction === 'outbound' ? 'issued' : 'recorded')) hold('register_not_final');
      } else if (!outcome(row)) hold('unresolved_outcome');
    });
    return { byId, byNumber, invalid };
  }
  const register = index('register');
  const aruba = index('aruba');
  const paired = new Set<number>();
  const series = new Map<string, { sequence: number; date: CivilDate; register: number }[]>();
  for (const [i, row] of input.register.entries()) {
    const position = { register: i + 1 };
    if (row.direction === 'outbound' && row.number) {
      // Preserve the series exactly. Never reinterpret a year suffix or discard leading sequence padding.
      const match = /^([1-9]\d{0,8})(?:\/([A-Z0-9][A-Z0-9_-]{0,9}))?$/.exec(row.number);
      if (!match || (!match[2] && !options.allowDefaultSeries) || match[2] === 'FV' || /^[12]\d{3}$/.test(match[2] ?? '')) block('unsupported_number', position);
      else {
        const code = match[2] ?? 'FV';
        const group = series.get(code) ?? [];
        group.push({ ...position, sequence: Number(match[1]), date: row.date });
        series.set(code, group);
      }
    }
    const j = (row.sdi_id ? aruba.byId.get(row.sdi_id) : undefined) ?? aruba.byNumber.get(identity(row));
    if (j === undefined) { block('missing_aruba', position); continue; }
    const other = input.aruba[j]!;
    const pair = { ...position, aruba: j + 1 };
    if (paired.has(j)) { block('duplicate_number', pair); continue; }
    paired.add(j);
    const before = counts.blockers;
    if (other.direction !== row.direction || other.supplier_vat !== row.supplier_vat || other.buyer_vat !== row.buyer_vat ||
        other.type !== row.type || other.number !== row.number || other.date !== row.date ||
        (other.emitter ?? 'supplier') !== (row.emitter ?? 'supplier')) block('document_mismatch', pair);
    if (other.sdi_id !== row.sdi_id) block('sdi_id_mismatch', pair);
    if (other.sha256 !== row.sha256) block('hash_mismatch', pair);
    if (counts.blockers !== before || register.invalid.has(i) || aruba.invalid.has(j) || !row.sha256) continue;
    if (options.verifyXml) {
      const problem = await options.verifyXml({ ...row, sha256: row.sha256 });
      if (problem) { block(problem, pair); continue; }
      counts.xml_verified++;
    }
    counts[outcome(other)!]++;
  }
  for (let j = 0; j < input.aruba.length; j++) if (!paired.has(j)) block('missing_register', { aruba: j + 1 });

  const openings: Opening[] = [];
  for (const code of [...series.keys()].sort()) {
    const group = series.get(code)!.sort((a, b) => a.sequence - b.sequence);
    for (const [i, entry] of group.entries()) {
      if (entry.sequence !== (group[i - 1]?.sequence ?? 0) + 1) block('sequence_gap', { register: entry.register });
      if (i && entry.date < group[i - 1]!.date) block('date_regression', { register: entry.register });
    }
    const last = group.at(-1)!;
    if (last.sequence >= 999_999_999) block('sequence_exhausted', { register: last.register });
    openings.push({ code, year: input.year, next_invoice_number: last.sequence + 1, last_date: last.date, format: code === 'FV' ? '{seq}' : '{seq}/{code}' });
  }

  return {
    version: 1,
    status: counts.blockers ? 'blocked' : historical ? 'history_only' : 'review',
    evidence: options.verifyXml ? 'local_xml' : 'declared_hashes',
    counts, by_reason, issues, omitted_issues: counts.blockers - issues.length,
    numbering_series: counts.blockers || historical ? [] : openings,
  };
}
