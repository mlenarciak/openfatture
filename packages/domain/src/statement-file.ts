// Standalone parser shared with the downloadable Node 22 example. No network or filesystem access.
export const maxStatementBytes = 512 * 1024;
export const maxStatementRows = 500;
export const statementAccount = /^[a-z][a-z0-9-]{0,11}$/;
export const statementHeader = 'reference,date,direction,amount,currency';
export type StatementTarget = { company: string; livemode: boolean; account: string };
export type StatementInput = {
  account: string; direction: 'credit' | 'debit'; amount: string; date: string; currency: 'EUR';
  reference_sha256: string; evidence_sha256: string;
};
export type FileProblem = 'size' | 'format' | 'header' | 'limit' | 'account' | 'company' | 'reference' | 'duplicate' | 'date' | 'direction' | 'amount' | 'currency';

export class StatementFileError extends Error {
  code: FileProblem;
  line: number;
  constructor(code: FileProblem, line = 0) {
    super(code);
    this.code = code;
    this.line = line;
  }
}
async function digest(input: Uint8Array<ArrayBuffer> | string) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), value => value.toString(16).padStart(2, '0')).join('');
}
function eur(amount: bigint) {
  return String(amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
}

function rome(now: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)!.value).join('-');
}

/**
 * Unquoted CSV with an exact header. A semicolon delimiter also permits a comma decimal.
 * The file fingerprint covers the unmodified bytes including BOM and line endings.
 * The reference is hashed without case folding or trimming. Nothing returns the raw input.
 */
export async function prepareStatement(bytes: Uint8Array<ArrayBuffer>, target: StatementTarget, now = new Date()) {
  const { company, livemode, account } = target;
  if (!/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company) || typeof livemode !== 'boolean') throw new StatementFileError('company');
  if (!statementAccount.test(account)) throw new StatementFileError('account');
  if (!bytes.length || bytes.byteLength > maxStatementBytes) throw new StatementFileError('size');
  // Freeze the input before the first asynchronous digest even if the caller reuses its buffer.
  const snapshot = new Uint8Array(bytes);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(snapshot); }
  catch { throw new StatementFileError('format'); }
  const lines = text.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();
  const header = lines.shift();
  const separator = header === statementHeader ? ',' : header === statementHeader.replaceAll(',', ';') ? ';' : null;
  if (!separator) throw new StatementFileError('header', 1);
  if (!lines.length || lines.length > maxStatementRows) throw new StatementFileError('limit');
  const today = rome(now);
  const evidence_sha256 = await digest(snapshot);
  const ids = new Set<string>();
  const entries: StatementInput[] = [];
  const sums = { credit: 0n, debit: 0n };
  for (const [index, raw] of lines.entries()) {
    const line = index + 2;
    const values = raw.split(separator);
    if (values.length !== 5) throw new StatementFileError('format', line);
    const [reference, date, direction, value, currency] = values;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/.test(reference) || /^of_(test|live|manage)_/i.test(reference)) throw new StatementFileError('reference', line);
    if (ids.has(reference)) throw new StatementFileError('duplicate', line);
    ids.add(reference);
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || date > today || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) throw new StatementFileError('date', line);
    if (direction !== 'credit' && direction !== 'debit') throw new StatementFileError('direction', line);
    const amount = separator === ';' ? value.replace(',', '.') : value;
    if (!/^(0|[1-9]\d{0,10})\.\d{2}$/.test(amount) || amount === '0.00') throw new StatementFileError('amount', line);
    if (currency !== 'EUR') throw new StatementFileError('currency', line);
    sums[direction] += BigInt(amount.replace('.', ''));
    entries.push({ account, date, direction, amount, currency, reference_sha256: await digest(reference), evidence_sha256 });
  }
  const summary = { company, livemode, account, evidence_sha256, rows: entries.length, credit: eur(sums.credit), debit: eur(sums.debit) };
  const confirmation = await digest(JSON.stringify(['statement-import.v1', summary, entries]));
  return { entries, summary, confirmation };
}
export type PreparedStatement = Awaited<ReturnType<typeof prepareStatement>>;

/** Existing entries keep the original importer and evidence even on overlapping statements. */
export async function verifyImport(row: Record<string, unknown>, input: StatementInput, target: StatementTarget, created: boolean) {
  const { review_sha256, ...rest } = row;
  const canonical = (x: unknown): string => Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']'
    : x && typeof x === 'object' ? '{' + Object.keys(x).sort().map(key =>
      JSON.stringify(key) + ':' + canonical((x as Record<string, unknown>)[key])).join(',') + '}' : JSON.stringify(x);
  if (row.object !== 'statement_movement' || typeof row.id !== 'string' || !/^stm_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.id) ||
      row.company !== target.company || row.livemode !== target.livemode || input.account !== target.account ||
      Object.entries(input).some(([key, value]) => (created || key !== 'evidence_sha256') && row[key] !== value) ||
      typeof row.evidence_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.evidence_sha256) ||
      await digest(canonical(rest)) !== review_sha256) throw new Error('statement_import_changed');
  const units = (amount: unknown) => {
    if (typeof amount !== 'string' || !/^(0|[1-9]\d{0,10})\.\d{2}$/.test(amount)) throw new Error('statement_import_changed');
    return BigInt(amount.replace('.', ''));
  };
  const full = units(row.amount);
  const matched = units(row.matched);
  const remaining = units(row.remaining);
  if (!Number.isSafeInteger(row.version) || Number(row.version) < 0 || full === 0n || matched + remaining !== full ||
      (row.version === 0 ? row.previous_sha256 !== null || row.state !== 'unmatched'
        : typeof row.previous_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.previous_sha256)) ||
      (created && row.version !== 0) || (row.state === 'excluded' ? matched !== 0n :
        row.state !== (!matched ? 'unmatched' : !remaining ? 'matched' : 'partial'))) throw new Error('statement_import_changed');
  return { id: row.id, sameEvidence: row.evidence_sha256 === input.evidence_sha256 };
}
