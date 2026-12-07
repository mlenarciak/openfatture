/**
 * The `sandbox` adapter (plan §2.2, §4.2.2, API-07): the in-process SdI simulator of every test mode. It runs
 * **the same validator as live** (`validateInvoiceXml` with the schema of the reception date) and answers with real
 * SdI codes and schema-valid receipts.
 *
 * How an outcome is chosen, in order:
 * 1. a `TF` scenario or `TF00000`: the provider refuses synchronously (`rejected`), nothing reaches SdI;
 * 2. the validator: what SdI would reject is rejected with the same codes. SdI stops at the file and format
 *    layer (L0), so an L0 failure reports L0 codes only; otherwise every L1/L2 code plus the registry lookups of the
 *    magic identifiers (00305, 00306/00324, 00311). 00404 uses the simulated SdI's memory of the company's files;
 * 3. the per-send `test_scenario`, then a magic recipient code (`magic.ts`);
 * 4. otherwise SdI's routing: `0000000` without a PEC address → MC; anything else → RC.
 * The delay: the scenario's, else 48 hours for `SL00000`, else `instant` (none) or `realistic` (seeded by invoice).
 *
 * The adapter is stateless: `submit` returns the scheduled events (reception now, the outcome after the delay on the
 * sandbox clock) and keeps the simulated SdI's memory in the core's per-company `SandboxRegistry` (test partition).
 * SdI decides files one at a time: the decision for an accepted file is recorded with a versioned write, so of two
 * concurrent files with one number the second to record gets 00404. The first answer for an attempt is stored, so
 * submitting it again gives the same answer, receipt bytes included. A batch is a transmission failure.
 *
 * It refuses to run outside test mode, with a network port, or on a file without the test-mode marker (SEC-02), and
 * it never writes a `FNAME#` guard: the file name comes from a stream seeded by the attempt, and the sandbox never
 * raises 00002 by itself. The core keeps sandbox IdSdIs and file names out of the global `SDIID#` and `PREF#` tables.
 */
import { findRulePack, IT_RULE_PACKS, todayInRome, type BilingualText, type CivilDate } from '@openfatture/domain';
import {
  allocateFileName, childAt, childrenOf, hasTestModeMarker, isSdiErrorCode, located, MAX_INVOICE_FILE_BYTES, parseXml, rewriteDatiTrasmissione, sdiErrorCode, selectSchema, serializeXml, sha256Hex,
  textAt, validateInvoiceXml, validateL1, XmlInputError, type InvoiceKey, type RandomInt, type ValidationIssue, type XmlElement,
} from '@openfatture/fatturapa';
import type { ArtifactRef, ArtifactStore, InvoicingProvider, ProviderCapabilities, ProviderContext, ProviderEvent, ProviderIssue, ProviderRef, SdiError, Submission, SubmitOptions, SubmitOutcome, TestScenario } from '../contract.js';
import { MAGIC_IDENTIFIERS, MAGIC_RECIPIENT_CODES, NO_CHANNEL_RECIPIENT_CODE, sandboxMeaning } from './magic.js';
import { buildReceipt, sandboxSdiId } from './receipts.js';
import { parseDuration, parseTestScenario } from './scenario.js';

/** An invoice the simulated SdI holds: one from a file it did not reject. */
export interface HeldInvoice {
  readonly idempotency_key: string;
  readonly received_at: string;
  /** The party that owns the numbering (`InvoiceKey.supplier`). */
  readonly supplier: string;
  readonly number: string;
  /** `Data`, in full. */
  readonly date: CivilDate;
  readonly document_type: string;
  readonly credit_note: boolean;
}

/** The answer the simulated SdI gave an attempt, stored so that submitting it again answers the same. */
export interface SandboxAnswer {
  readonly received_at: string;
  readonly outcome: 'RC' | 'MC' | 'NS';
  readonly errors?: readonly SdiError[];
  /** Sandbox clock time from reception to the outcome. */
  readonly delay_ms: number;
}

/**
 * The simulated SdI's memory of one company, kept by the core in that company's test partition (`CMP#<cmp>#test`),
 * never in a table another company or live mode reads.
 */
export interface SandboxRegistry {
  /** The answer already given to an attempt. */
  answer(company: string, idempotency_key: string): Promise<SandboxAnswer | undefined>;
  /** The invoices held with this supplier and number, and their version. */
  held(company: string, supplier: string, number: string): Promise<{ readonly invoices: readonly HeldInvoice[]; readonly version: number }>;
  /**
   * Records the attempt's answer and, for a file SdI accepted, its invoice, in one atomic write. Resolves `false`,
   * recording nothing, when the invoices held for that supplier and number moved past `version` (another file was
   * decided first): look again. An attempt that already has an answer keeps it, and the call resolves `true`.
   */
  record(company: string, entry: { readonly idempotency_key: string; readonly answer: SandboxAnswer; readonly invoice?: HeldInvoice; readonly version: number }): Promise<boolean>;
}

/**
 * 00404 [Elenco controlli 2.1, "Controllo fattura duplicata"]: same numbering party and number, and the same year, or
 * the same full date when the new file has Art73 = SI (whatever the held file had); a TD04 collides only with a TD04.
 */
export function sameInvoice(candidate: Omit<HeldInvoice, 'idempotency_key' | 'received_at'> & { readonly art73: boolean }, held: HeldInvoice): boolean {
  if (candidate.supplier !== held.supplier || candidate.number !== held.number) return false;
  const sameTime = candidate.art73 ? candidate.date === held.date : candidate.date.slice(0, 4) === held.date.slice(0, 4);
  return sameTime && (candidate.credit_note || held.credit_note ? candidate.document_type === held.document_type : true);
}

export class MemorySandboxRegistry implements SandboxRegistry {
  private readonly answers = new Map<string, SandboxAnswer>();
  private readonly invoices = new Map<string, HeldInvoice[]>();
  private readonly versions = new Map<string, number>();
  async answer(company: string, idempotency_key: string): Promise<SandboxAnswer | undefined> {
    return this.answers.get(JSON.stringify([company, idempotency_key]));
  }
  async held(company: string, supplier: string, number: string) {
    const key = JSON.stringify([company, supplier, number]);
    return { invoices: [...(this.invoices.get(key) ?? [])], version: this.versions.get(key) ?? 0 };
  }
  async record(company: string, entry: { readonly idempotency_key: string; readonly answer: SandboxAnswer; readonly invoice?: HeldInvoice; readonly version: number }): Promise<boolean> {
    const answerKey = JSON.stringify([company, entry.idempotency_key]);
    if (this.answers.has(answerKey)) return true;
    if (entry.invoice) {
      const key = JSON.stringify([company, entry.invoice.supplier, entry.invoice.number]);
      if ((this.versions.get(key) ?? 0) !== entry.version) return false;
      this.invoices.set(key, [...(this.invoices.get(key) ?? []), entry.invoice]);
      this.versions.set(key, entry.version + 1);
    }
    this.answers.set(answerKey, entry.answer);
    return true;
  }
}

/** Artifacts in memory, for tests, the browser demo and self-host development. */
export class MemoryArtifactStore implements ArtifactStore {
  readonly objects = new Map<string, Uint8Array>();
  async put(data: Uint8Array, contentType: string): Promise<ArtifactRef> {
    const sha256 = await sha256Hex(data);
    this.objects.set(`sha256/${sha256}`, data.slice());
    return { key: `sha256/${sha256}`, sha256, bytes: data.byteLength, content_type: contentType };
  }
  async get(ref: ArtifactRef): Promise<Uint8Array> {
    const data = this.objects.get(ref.key);
    if (!data) throw new RangeError(`No artifact ${ref.key}`);
    return data.slice();
  }
}

export type SandboxSpeed = 'instant' | 'realistic';
/** The sandbox takes no network port and no file-name guard: it is sealed from the real world (SEC-02). */
export interface SandboxContext extends ProviderContext {
  readonly http?: never;
  readonly tokens?: never;
  readonly secrets?: never;
  readonly file_names?: never;
  readonly sandbox: { readonly company: string; readonly registry: SandboxRegistry; readonly speed?: SandboxSpeed };
}

export class SandboxModeError extends Error {
  constructor(readonly reason: 'live_mode' | 'network_port' | 'unmarked_file' = 'live_mode') {
    super(`The sandbox adapter runs in test mode only, sealed, on test-mode files (${reason})`);
    this.name = 'SandboxModeError';
  }
}

export const SANDBOX_CAPABILITIES: ProviderCapabilities = Object.freeze<ProviderCapabilities>({
  signing: 'none', file_name_authority: 'client', lotto: false, dry_run: false, duplicate_guard: 'none',
  // Whatever SdI runs on the reception date (`selectSchema`).
  schema_versions: Object.freeze(['1.2.3', '1.2.4'] as const),
  // Received-invoice fixtures arrive with the test helpers (PR-35, PR-42).
  receive: Object.freeze({ routing: 'none', delivery: Object.freeze([]) }),
  limits: Object.freeze({ max_file_bytes: MAX_INVOICE_FILE_BYTES, buckets: Object.freeze([]) }),
  latency_allowance_days: 0,
});

const encoder = new TextEncoder();
const HEADER = ['FatturaElettronicaHeader'];
const TRANSMISSION = [...HEADER, 'DatiTrasmissione'];
const CUSTOMER = [...HEADER, 'CessionarioCommittente', 'DatiAnagrafici'];
const TRANSMITTER = [...TRANSMISSION, 'IdTrasmittente', 'IdCodice'];

/** A deterministic `RandomInt` from SHA-256 of `seed` (128 bytes, rejection-sampled): the same seed, the same file name. */
async function seededRandom(seed: string): Promise<RandomInt> {
  const bytes: number[] = [];
  for (let block = 0; block < 4; block++) {
    const hex = await sha256Hex(encoder.encode(`${seed}#${block}`));
    for (let index = 0; index < hex.length; index += 2) bytes.push(Number.parseInt(hex.slice(index, index + 2), 16));
  }
  let next = 0;
  return max => {
    if (!Number.isInteger(max) || max < 1 || max > 256) throw new RangeError('max must be an integer from 1 to 256');
    const limit = 256 - (256 % max);
    while (next < bytes.length) {
      const byte = bytes[next++]!;
      if (byte < limit) return byte % max;
    }
    throw new RangeError('The seeded stream is exhausted');
  };
}

/** The sandbox never simulates 00002 (a file name already used), so its names need no guard. */
const NO_GUARD = Object.freeze({ reserve: async () => true });

const simulatedHint = (origin: 'test_scenario' | 'recipient_code', recipient?: string): BilingualText => origin === 'recipient_code'
  ? { it: `Esito simulato dalla sandbox per il codice destinatario ${recipient}: il file potrebbe essere valido. Per un altro esito usa un altro codice destinatario, o invia di nuovo con un test_scenario.`, en: `Outcome simulated by the sandbox for the recipient code ${recipient}: the file itself may be valid. For another outcome use another recipient code, or send again with a test_scenario.` }
  : { it: 'Esito simulato dalla sandbox come richiesto dal test_scenario: il file potrebbe essere valido.', en: 'Outcome simulated by the sandbox as the test_scenario asked: the file itself may be valid.' };

/** An `Errore` with SdI's description. Only codes SdI uses: the sandbox never invents one. */
export function sdiError(code: string, origin: SdiError['origin'], extra: Partial<Pick<SdiError, 'detail' | 'fatturapa_path' | 'pointer' | 'hint'>> = {}): SdiError {
  if (!isSdiErrorCode(code)) throw new RangeError(`Not an SdI error code: ${code}`);
  const known = sdiErrorCode(code);
  return { code, description: known.description, summary: known.summary, ...extra, hint: extra.hint ?? known.hint, origin };
}

const fromIssue = (issue: ValidationIssue): SdiError => sdiError(issue.code, 'validator', {
  hint: issue.hint, ...(issue.detail ? { detail: issue.detail } : {}), ...(issue.fatturapa_path ? { fatturapa_path: issue.fatturapa_path } : {}), ...(issue.pointer ? { pointer: issue.pointer } : {}),
});

/** SdI's registry lookups of the magic identifiers: values that pass every local check but that SdI does not know. */
function registryErrors(root: XmlElement): SdiError[] {
  const doc = located(root);
  const errors: SdiError[] = [];
  const recipient = childAt(doc, ...TRANSMISSION, 'CodiceDestinatario');
  if (recipient?.node.text === MAGIC_IDENTIFIERS.recipient_code) errors.push(sdiError('00311', 'registry', { fatturapa_path: recipient.path }));
  const customer = childAt(doc, ...CUSTOMER);
  const vat = childAt(customer, 'IdFiscaleIVA', 'IdCodice');
  const italianVat = textAt(customer, 'IdFiscaleIVA', 'IdPaese') === 'IT';
  if (italianVat && vat?.node.text === MAGIC_IDENTIFIERS.vat_number) errors.push(sdiError('00305', 'registry', { fatturapa_path: vat.path }));
  const taxCode = childAt(customer, 'CodiceFiscale');
  // Next to an Italian P.IVA SdI checks that both belong to one person (00324); it does not check a foreign one.
  if (taxCode?.node.text === MAGIC_IDENTIFIERS.tax_code) errors.push(sdiError(italianVat ? '00324' : '00306', 'registry', { fatturapa_path: taxCode.path }));
  return errors;
}

/** The `realistic` delay, seeded by the invoice (plan §2.2): NS in 1 to 30 minutes, RC and MC in 5 minutes to 6 hours. */
async function realisticDelay(seed: string, outcome: 'RC' | 'MC' | 'NS'): Promise<number> {
  const fraction = Number.parseInt((await sha256Hex(encoder.encode(`delay:${seed}`))).slice(0, 8), 16) / 2 ** 32;
  const [from, to] = outcome === 'NS' ? [60_000, 30 * 60_000] : [5 * 60_000, 6 * 3_600_000];
  return Math.round(from + fraction * (to - from));
}

function assertSandbox(ctx: ProviderContext): void {
  if (ctx.mode !== 'test') throw new SandboxModeError('live_mode');
  const ports = ctx as { readonly http?: unknown; readonly tokens?: unknown; readonly secrets?: unknown; readonly file_names?: unknown };
  if (ports.http !== undefined || ports.tokens !== undefined || ports.secrets !== undefined || ports.file_names !== undefined) throw new SandboxModeError('network_port');
}

const refusal = (code: string, message: BilingualText): SubmitOutcome => ({ kind: 'rejected', issues: [{ code, source: 'provider', message } satisfies ProviderIssue] });

const TF_MESSAGE = {
  test_scenario: { it: 'Trasmissione non riuscita, simulata dalla sandbox come richiesto dal test_scenario: il file non è arrivato allo SdI. Invia di nuovo senza un test_scenario con esito TF.', en: 'Transmission failed, simulated by the sandbox as the test_scenario asked: the file did not reach SdI. Send again without a test_scenario with outcome TF.' },
  recipient_code: { it: `Trasmissione non riuscita, simulata dalla sandbox per il codice destinatario ${MAGIC_RECIPIENT_CODES.transmission_failed}, che dà questo esito a ogni invio senza test_scenario: il file non è arrivato allo SdI. Per un altro esito invia di nuovo con un test_scenario.`, en: `Transmission failed, simulated by the sandbox for the recipient code ${MAGIC_RECIPIENT_CODES.transmission_failed}, which gives this outcome on every send without a test_scenario: the file did not reach SdI. For another outcome send again with a test_scenario.` },
} as const;

async function submit(submission: Submission, options: SubmitOptions, ctx: SandboxContext): Promise<SubmitOutcome> {
  assertSandbox(ctx);
  if (options.dry_run) throw new RangeError('The sandbox has no dry run: validate with @openfatture/fatturapa');
  if (!submission.file_name) throw new RangeError('The sandbox is client-named: prepare() allocates the file name');
  const scenario = options.test_scenario ? parseTestScenario(ctx.mode, options.test_scenario) : undefined;
  const { company, registry } = ctx.sandbox;
  const bytes = await ctx.artifacts.get(submission.prepared);
  const stored = await registry.answer(company, submission.idempotency_key);
  let root: XmlElement | undefined;
  try {
    root = await parseXml(bytes);
  } catch (error) {
    if (!(error instanceof XmlInputError)) throw error;
  }
  if (root && !hasTestModeMarker(root)) throw new SandboxModeError('unmarked_file');
  if (root && childrenOf(located(root), 'FatturaElettronicaBody').length > 1) {
    return refusal('sandbox_batch_not_supported', { it: 'La sandbox non accetta lotti: un file, una fattura.', en: 'The sandbox does not take batches: one file, one invoice.' });
  }
  const transmission = root ? childAt(located(root), ...TRANSMISSION) : undefined;
  const recipient = textAt(transmission, 'CodiceDestinatario');
  const pec = textAt(transmission, 'PECDestinatario');
  const meaning = recipient === undefined ? undefined : sandboxMeaning('test', recipient);
  const chosen: { readonly scenario: TestScenario; readonly origin: 'test_scenario' | 'recipient_code' } | undefined = scenario
    ? { scenario, origin: 'test_scenario' }
    : meaning?.kind === 'recipient_code' ? { scenario: meaning.scenario, origin: 'recipient_code' } : undefined;
  if (!stored && chosen?.scenario.outcome === 'TF') return refusal('sandbox_transmission_failure', TF_MESSAGE[chosen.origin]);

  const hash = await sha256Hex(bytes);
  const answer = stored ?? await decide({ submission, ctx, bytes, root, recipient, pec, chosen });
  const received = new Date(answer.received_at);
  const { outcome, errors: rejection } = answer;
  const sdi_id = await sandboxSdiId(submission.invoice_id, submission.attempt);
  const ref: ProviderRef = { adapter: 'sandbox', file_name: submission.file_name, sdi_id };
  const outcomeAt = new Date(received.getTime() + answer.delay_ms);
  const receipt = buildReceipt({
    type: outcome, sdi_id, invoice_file_name: submission.file_name, hash, received_at: received, outcome_at: outcomeAt,
    ...(recipient ? { recipient_code: recipient } : {}), ...(rejection ? { errors: rejection } : {}),
  });
  const xml = await ctx.artifacts.put(encoder.encode(receipt.xml), 'application/xml');
  // Dedupe keys from the attempt, never from the sandbox IdSdI, which is not unique across companies.
  const events: ProviderEvent[] = [
    { type: 'outbound.state', dedupe_key: `sandbox:${submission.idempotency_key}:submitted`, adapter: 'sandbox', occurred_at: received.toISOString(), ref, state: 'submitted', provider_status: 'received' },
    {
      type: 'outbound.message', dedupe_key: `sandbox:${submission.idempotency_key}:${outcome}`, adapter: 'sandbox', occurred_at: outcomeAt.toISOString(), raw: xml, ref,
      message: {
        type: outcome, file_name: receipt.file_name, sdi_id, xml, hash, ...(rejection ? { errors: rejection } : {}),
        ...(outcome === 'RC' ? { delivered_at: outcomeAt.toISOString() } : {}), ...(outcome === 'MC' ? { available_at: todayInRome(outcomeAt) } : {}),
      },
    },
  ];
  return { kind: 'accepted', ref, accepted_at: received.toISOString(), events };
}

/** What the simulated SdI answers a file it has not answered yet, recorded before it is returned. */
async function decide(input: {
  readonly submission: Submission; readonly ctx: SandboxContext; readonly bytes: Uint8Array; readonly root: XmlElement | undefined;
  readonly recipient: string | undefined; readonly pec: string | undefined;
  readonly chosen: { readonly scenario: TestScenario; readonly origin: 'test_scenario' | 'recipient_code' } | undefined;
}): Promise<SandboxAnswer> {
  const { submission, ctx, bytes, root, recipient, pec, chosen } = input;
  const { company, registry } = ctx.sandbox;
  const received = ctx.clock();
  const day = todayInRome(received);
  const rules = findRulePack(day) ?? IT_RULE_PACKS[IT_RULE_PACKS.length - 1]!;
  for (let tries = 0; ; tries++) {
    // The validator, as live. 00404 needs the registry, which is asynchronous: take the file's key first, then look it up.
    const keys: InvoiceKey[] = [];
    if (root) validateL1(root, { reception_date: day, invoice_registered: key => (keys.push(key), false) });
    const key = keys[0];
    const date = root ? textAt(located(root), 'FatturaElettronicaBody', 'DatiGenerali', 'DatiGeneraliDocumento', 'Data') : undefined;
    const candidate = key && date ? { supplier: key.supplier, number: key.number, date: date as CivilDate, document_type: key.document_type, credit_note: key.credit_note, art73: key.date !== undefined } : undefined;
    const held = candidate ? await registry.held(company, candidate.supplier, candidate.number) : { invoices: [], version: 0 };
    const duplicate = candidate !== undefined && held.invoices.some(other => other.idempotency_key !== submission.idempotency_key && sameInvoice(candidate, other));
    const report = await validateInvoiceXml(bytes, {
      schemas: selectSchema({ send_date: day, adapter: 'sandbox', rules }).validate_with, reception_date: day,
      file: { name: submission.file_name!, size: bytes.byteLength }, invoice_registered: () => duplicate,
    });
    const fileLayer = report.issues.filter(issue => issue.layer === 'L0');
    const errors = fileLayer.length > 0 ? fileLayer.map(fromIssue) : [...report.issues.map(fromIssue), ...(root ? registryErrors(root) : [])];

    // TF returned before: what is left is an SdI outcome.
    const routed: 'RC' | 'MC' = recipient === NO_CHANNEL_RECIPIENT_CODE && !pec ? 'MC' : 'RC';
    const outcome: 'RC' | 'MC' | 'NS' = errors.length > 0 ? 'NS' : (chosen?.scenario.outcome as 'RC' | 'MC' | 'NS' | undefined) ?? routed;
    const rejection = errors.length > 0
      ? errors.slice(0, 200)
      : outcome === 'NS' ? chosen!.scenario.errors!.map(code => sdiError(code, chosen!.origin, { hint: simulatedHint(chosen!.origin, recipient) })) : undefined;
    const delay_ms = chosen?.scenario.delay !== undefined ? parseDuration(chosen.scenario.delay) : ctx.sandbox.speed === 'realistic' ? await realisticDelay(submission.invoice_id, outcome) : 0;
    const answer: SandboxAnswer = { received_at: received.toISOString(), outcome, delay_ms, ...(rejection ? { errors: rejection } : {}) };

    // SdI keeps every file it does not reject: a later file with the same key gets 00404.
    const invoice = outcome !== 'NS' && candidate ? { idempotency_key: submission.idempotency_key, received_at: answer.received_at, supplier: candidate.supplier, number: candidate.number, date: candidate.date, document_type: candidate.document_type, credit_note: candidate.credit_note } : undefined;
    if (await registry.record(company, { idempotency_key: submission.idempotency_key, answer, version: held.version, ...(invoice ? { invoice } : {}) })) {
      return (await registry.answer(company, submission.idempotency_key)) ?? answer;
    }
    if (tries >= 4) throw new Error('The sandbox registry keeps changing: submit again');
  }
}

export const sandboxProvider: InvoicingProvider<SandboxContext> = Object.freeze<InvoicingProvider<SandboxContext>>({
  id: 'sandbox',
  capabilities: SANDBOX_CAPABILITIES,
  async prepare(input, ctx) {
    assertSandbox(ctx);
    const parsed = await parseXml(input.canonical);
    if (!hasTestModeMarker(parsed)) throw new SandboxModeError('unmarked_file');
    const tree = rewriteDatiTrasmissione(parsed, { kind: 'neutral' });
    const bytes = encoder.encode(serializeXml(tree));
    const id = textAt(located(tree), ...TRANSMITTER)!;
    const { file_name } = await allocateFileName({ transmitter: { country: 'IT', id }, registry: NO_GUARD, random: await seededRandom(`${input.invoice_id}:${input.attempt}`) });
    return { bytes, sha256: await sha256Hex(bytes), file_name };
  },
  submit,
  // The sandbox never answers `unknown` or `duplicate`, so there is never anything to reconcile.
  async reconcile(_submission, ctx) {
    assertSandbox(ctx);
    return { found: null, confidence: 'none' };
  },
});
