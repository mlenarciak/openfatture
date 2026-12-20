/**
 * Read-only reconciliation of two independent ledgers and a live OpenFatture receipt window.
 * Supply a trusted transport and immutable export reader. No side effects on import.
 */
import {
  check, compareEvidence, evidence, inspectOriginal, ledgerSchema, reasonOf, scopeSchema,
  type Evidence, type Reason, type ReceiptScope, type Source,
} from './received-evidence.js';
import { pollReceived, type PollOptions } from './received-poll.js';

export type { Evidence, ReceiptScope };
export interface ReviewOptions extends PollOptions {
  readonly expected: ReceiptScope;
  readonly formerProvider: unknown;
  readonly accounting: unknown;
  /** One-based row in formerProvider.rows, resolved by the caller against an offline export. */
  readonly readFormerXml: (row: number) => Promise<Uint8Array>;
}

interface Finding { source: Source; row?: number; reason: Reason }
interface Entry { source: Exclude<Source, 'run'>; row: number; evidence: Evidence }
export interface ReviewReport {
  status: 'hold' | 'matched';
  examined: Record<Entry['source'], number>;
  matched: number;
  findings: Finding[];
}

/** Compare deliveries with independent bookkeeping. No record wins a duplicate or ambiguous match. */
function reconcile(deliveries: Entry[], accounting: Entry[], findings: Finding[]): number {
  const ambiguous = new Set<Entry>();
  const hold = ({ source, row }: Entry, reason: Reason) => findings.push({ source, row, reason });
  const index = (entries: Entry[]) => {
    const ids = new Map<string, Entry>();
    const invoices = new Map<string, Entry>();
    for (const entry of entries) {
      const row = entry.evidence;
      // Only a single body is supported. Preserve the full number, including leading zeroes and series.
      const invoice = JSON.stringify([row.buyer_vat, row.supplier_country, row.supplier_vat, row.date.slice(0, 4), row.number]);
      // One corrupt entry can reuse the delivery ID of one invoice and the number of another.
      // Mark both earlier records ambiguous so neither can survive as an apparent match.
      const byId = ids.get(row.sdi_id);
      const byNumber = invoices.get(invoice);
      const collide = (earlier: Entry, reason: Reason) => {
        if (!ambiguous.has(earlier)) hold(earlier, reason);
        hold(entry, reason);
        ambiguous.add(entry);
        ambiguous.add(earlier);
      };
      if (byId) collide(byId, 'duplicate_delivery');
      if (byNumber && byNumber !== byId) collide(byNumber, 'duplicate_invoice');
      if (!ids.has(row.sdi_id)) ids.set(row.sdi_id, entry);
      if (!invoices.has(invoice)) invoices.set(invoice, entry);
    }
    return ids;
  };
  const received = index(deliveries);
  const register = index(accounting);
  let matched = 0;
  for (const [id, delivery] of received) {
    const booked = register.get(id);
    if (!booked) { hold(delivery, 'missing_register'); continue; }
    if (ambiguous.has(booked) || ambiguous.has(delivery)) continue;
    const discrepancy = compareEvidence(delivery.evidence, booked.evidence);
    if (discrepancy) {
      hold(delivery, discrepancy);
      hold(booked, discrepancy);
    } else matched++;
  }
  for (const [id, entry] of register) if (!received.has(id)) hold(entry, 'missing_delivery');
  if (accounting.length === 0 && deliveries.length === 0) findings.push({ source: 'run', reason: 'missing_evidence' });
  return matched;
}

/** Nothing identifying a buyer, invoice, file or credential is copied into this report. */
export async function reviewReceived(options: ReviewOptions): Promise<ReviewReport> {
  const examined = { former_provider: 0, accounting: 0, openfatture: 0 };
  const findings: Finding[] = [];
  const deliveries: Entry[] = [];
  const accounting: Entry[] = [];
  let matched = 0;
  try {
    const scope = scopeSchema.safeParse(options.expected);
    check(scope.success && Date.parse(scope.data.from) < Date.parse(scope.data.until)
      && Date.parse(scope.data.until) <= (options.now ?? Date.now)(), 'invalid_scope');
    const expected = scope.data;
    const manifest = (source: 'former_provider' | 'accounting', input: unknown) => {
      const parsed = ledgerSchema.safeParse(input);
      check(parsed.success && parsed.data.source === source && parsed.data.row_count === parsed.data.rows.length, 'incomplete_ledger');
      const ledger = parsed.data;
      check((Object.keys(scopeSchema.shape) as (keyof ReceiptScope)[]).every(field => ledger.scope[field] === expected[field]), 'invalid_scope');
      return ledger;
    };
    const former = manifest('former_provider', options.formerProvider);
    const register = manifest('accounting', options.accounting);
    for (const { source, rows } of [former, register]) {
      for (const [i, raw] of rows.entries()) {
        const row = i + 1;
        examined[source]++;
        try {
          const record = evidence(raw, expected);
          if (source === 'accounting') {
            accounting.push({ source, row, evidence: record });
          } else {
            const original = await inspectOriginal(await options.readFormerXml(row), record, expected);
            const mismatch = compareEvidence(original, record);
            if (mismatch) findings.push({ source, row, reason: mismatch });
            else deliveries.push({ source, row, evidence: original });
          }
        } catch (error) { findings.push({ source, row, reason: reasonOf(error, 'artifact_unavailable') }); }
      }
    }
    await pollReceived(expected, options, {
      accept(row, evidence) {
        examined.openfatture++;
        deliveries.push({ source: 'openfatture', row, evidence });
      },
      reject(row, reason) {
        examined.openfatture++;
        findings.push({ source: 'openfatture', row, reason });
      },
    });
    matched = reconcile(deliveries, accounting, findings);
  } catch (error) {
    findings.push({ source: 'run', reason: reasonOf(error, 'api_failure') });
  }
  return { status: findings.length ? 'hold' : 'matched', examined, matched, findings };
}
