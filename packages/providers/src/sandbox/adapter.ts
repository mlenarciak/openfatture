/**
 * The `sandbox` adapter (plan §2.2, §4.2.2, API-07): the in-process SdI simulator of every test mode. It runs
 * **the same validator as live** (`validateInvoiceXml` with the schema of the reception date) and answers with real
 * SdI codes and schema-valid receipts.
 *
 * How an outcome is chosen, in order:
 * 1. a `TF` scenario or `TF00000`: the provider refuses synchronously (`rejected`), nothing reaches SdI;
 * 2. the validator: what SdI would reject is rejected with the same codes. SdI stops at the file and format
 *    layer (L0), so an L0 failure reports L0 codes only; otherwise every L1/L2 code plus the registry lookups of the
 *    magic identifiers (00305, 00306/00324, 00311). 00404 uses the registry of files the simulated SdI accepted;
 * 3. the per-send `test_scenario`, then a magic recipient code (`magic.ts`);
 * 4. otherwise RC.
 * The delay: the scenario's, else 48 hours for `SL00000`, else `instant` (none) or `realistic` (seeded by attempt).
 *
 * The adapter is stateless: `submit` returns the scheduled events (reception now, the outcome after the delay on the
 * sandbox clock) and records the accepted invoice keys in the core's `SandboxRegistry`. Resubmitting the same attempt
 * (same idempotency key) gives the same answer. It refuses to run outside test mode.
 */
import { findRulePack, IT_RULE_PACKS, todayInRome } from '@openfatture/domain';
import {
  allocateFileName, childAt, isSdiErrorCode, located, MAX_INVOICE_FILE_BYTES, parseXml, rewriteDatiTrasmissione, SDI_RULES, sdiErrorCode, selectSchema, serializeXml, sha256Hex, textAt,
  validateInvoiceXml, validateL1, XmlInputError, type InvoiceKey, type RandomInt, type ValidationIssue, type XmlElement,
} from '@openfatture/fatturapa';
import type { ArtifactRef, ArtifactStore, InvoicingProvider, ProviderCapabilities, ProviderContext, ProviderEvent, ProviderRef, SdiError, Submission, SubmitOptions, SubmitOutcome, TestScenario } from '../contract.js';
import { MAGIC_IDENTIFIERS, sandboxMeaning } from './magic.js';
import { buildReceipt, sandboxSdiId } from './receipts.js';
import { parseDuration, parseTestScenario } from './scenario.js';

/** The simulated SdI's memory of accepted invoices (00404), kept by the core in the test partition. */
export interface SandboxRegistry {
  /** True when SdI holds a non-rejected invoice with this key from a submission other than `except`. */
  invoiceRegistered(key: InvoiceKey, except: string): Promise<boolean>;
  record(entry: { readonly idempotency_key: string; readonly keys: readonly InvoiceKey[] }): Promise<void>;
}

/** 00404 matching [Elenco controlli 2.1]: the full date with Art73, else the year; a TD04 collides only with a TD04. */
export const sameInvoiceKey = (candidate: InvoiceKey, held: InvoiceKey) => candidate.supplier === held.supplier && candidate.number === held.number
  && (candidate.date !== undefined ? candidate.date === held.date : candidate.year === held.year)
  && (candidate.credit_note || held.credit_note ? candidate.document_type === held.document_type : true);

export class MemorySandboxRegistry implements SandboxRegistry {
  readonly entries: { readonly idempotency_key: string; readonly key: InvoiceKey }[] = [];
  async invoiceRegistered(key: InvoiceKey, except: string): Promise<boolean> {
    return this.entries.some(entry => entry.idempotency_key !== except && sameInvoiceKey(key, entry.key));
  }
  async record(entry: { readonly idempotency_key: string; readonly keys: readonly InvoiceKey[] }): Promise<void> {
    this.entries.push(...entry.keys.map(key => ({ idempotency_key: entry.idempotency_key, key })));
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
export interface SandboxContext extends ProviderContext {
  readonly sandbox: { readonly registry: SandboxRegistry; readonly speed?: SandboxSpeed };
}

export class SandboxModeError extends Error {
  constructor() {
    super('The sandbox adapter runs in test mode only');
    this.name = 'SandboxModeError';
  }
}

export const SANDBOX_CAPABILITIES: ProviderCapabilities = Object.freeze<ProviderCapabilities>({
  signing: 'none', file_name_authority: 'client', lotto: false, dry_run: false, duplicate_guard: 'none',
  // Whatever SdI runs on the reception date (`selectSchema`).
  schema_versions: ['1.2.3', '1.2.4'],
  // Received-invoice fixtures arrive with the test helpers (PR-35, PR-42).
  receive: { routing: 'none', delivery: [] },
  limits: { max_file_bytes: MAX_INVOICE_FILE_BYTES, buckets: [] },
  latency_allowance_days: 0,
});

const encoder = new TextEncoder();
const HEADER = ['FatturaElettronicaHeader'];
const RECIPIENT = [...HEADER, 'DatiTrasmissione', 'CodiceDestinatario'];
const CUSTOMER = [...HEADER, 'CessionarioCommittente', 'DatiAnagrafici'];
const TRANSMITTER = [...HEADER, 'DatiTrasmissione', 'IdTrasmittente', 'IdCodice'];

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

const GENERIC_HINT = 'Correggi il dato indicato e invia di nuovo la fattura.';
const HINTS: Readonly<Record<string, string>> = {
  '00311': 'Verifica il codice destinatario con il cliente, oppure indica 0000000 e la sua PEC.',
  '00324': 'Partita IVA e codice fiscale del cliente devono appartenere allo stesso soggetto.',
};
const hintOf = (code: string) => SDI_RULES.find(rule => rule.code === code)?.fix.it ?? HINTS[code] ?? GENERIC_HINT;

/** An `Errore`: SdI's description, then the detail and the FatturaPA path when known (never a value of the file). */
export function sdiError(code: string, detail?: { readonly text?: string; readonly path?: string }): SdiError {
  const official = isSdiErrorCode(code) ? sdiErrorCode(code).description : code;
  return { code, description: [official, detail?.text, detail?.path].filter(Boolean).join(' - '), hint: hintOf(code) };
}

const fromIssue = (issue: ValidationIssue): SdiError => sdiError(issue.code, { ...(issue.detail ? { text: issue.detail.it } : {}), ...(issue.fatturapa_path ? { path: issue.fatturapa_path } : {}) });

/** SdI's registry lookups of the magic identifiers: values that pass every local check but that SdI does not know. */
function registryErrors(root: XmlElement): SdiError[] {
  const doc = located(root);
  const errors: SdiError[] = [];
  const recipient = childAt(doc, ...RECIPIENT);
  if (recipient?.node.text === MAGIC_IDENTIFIERS.recipient_code) errors.push(sdiError('00311', { path: recipient.path }));
  const customer = childAt(doc, ...CUSTOMER);
  const vat = childAt(customer, 'IdFiscaleIVA', 'IdCodice');
  if (textAt(customer, 'IdFiscaleIVA', 'IdPaese') === 'IT' && vat?.node.text === MAGIC_IDENTIFIERS.vat_number) errors.push(sdiError('00305', { path: vat.path }));
  const taxCode = childAt(customer, 'CodiceFiscale');
  if (taxCode?.node.text === MAGIC_IDENTIFIERS.tax_code) errors.push(sdiError(vat ? '00324' : '00306', { path: taxCode.path }));
  return errors;
}

/** The `realistic` delay, seeded by the attempt: NS in 1 to 30 minutes, RC and MC in 5 minutes to 6 hours. */
async function realisticDelay(seed: string, outcome: 'RC' | 'MC' | 'NS'): Promise<number> {
  const fraction = Number.parseInt((await sha256Hex(encoder.encode(`delay:${seed}`))).slice(0, 8), 16) / 2 ** 32;
  const [from, to] = outcome === 'NS' ? [60_000, 30 * 60_000] : [5 * 60_000, 6 * 3_600_000];
  return Math.round(from + fraction * (to - from));
}

function assertTestMode(ctx: ProviderContext): void {
  if (ctx.mode !== 'test') throw new SandboxModeError();
}

async function submit(submission: Submission, options: SubmitOptions, ctx: SandboxContext): Promise<SubmitOutcome> {
  assertTestMode(ctx);
  if (options.dry_run) throw new RangeError('The sandbox has no dry run: validate with @openfatture/fatturapa');
  if (!submission.file_name) throw new RangeError('The sandbox is client-named: prepare() allocates the file name');
  const scenario = options.test_scenario ? parseTestScenario(ctx.mode, options.test_scenario) : undefined;
  const bytes = await ctx.artifacts.get(submission.prepared);
  const received = ctx.clock();
  const day = todayInRome(received);
  let root: XmlElement | undefined;
  try {
    root = await parseXml(bytes);
  } catch (error) {
    if (!(error instanceof XmlInputError)) throw error;
  }
  const recipient = root ? textAt(located(root), ...RECIPIENT) : undefined;
  const meaning = recipient === undefined ? undefined : sandboxMeaning('test', recipient);
  const chosen: TestScenario | undefined = scenario ?? (meaning?.kind === 'recipient_code' ? meaning.scenario : undefined);
  if (chosen?.outcome === 'TF') {
    return { kind: 'rejected', issues: [{ code: 'sandbox_transmission_failure', source: 'provider', message: { it: 'Trasmissione non riuscita (simulata dal sandbox): il file non è arrivato allo SdI. Invia di nuovo.', en: 'Transmission failed (simulated by the sandbox): the file did not reach SdI. Send it again.' } }] };
  }

  // The validator, as live. 00404 needs the registry, which is asynchronous: collect the keys first, then look them up.
  const keys: InvoiceKey[] = [];
  if (root) validateL1(root, { reception_date: day, invoice_registered: key => (keys.push(key), false) });
  const held = new Set<string>();
  for (const key of keys) if (await ctx.sandbox.registry.invoiceRegistered(key, submission.idempotency_key)) held.add(JSON.stringify(key));
  const rules = findRulePack(day) ?? IT_RULE_PACKS[IT_RULE_PACKS.length - 1]!;
  const report = await validateInvoiceXml(bytes, {
    schemas: selectSchema({ send_date: day, adapter: 'sandbox', rules }).validate_with, reception_date: day,
    file: { name: submission.file_name, size: bytes.byteLength }, invoice_registered: key => held.has(JSON.stringify(key)),
  });
  const fileLayer = report.issues.filter(issue => issue.layer === 'L0');
  const errors = fileLayer.length > 0 ? fileLayer.map(fromIssue) : [...report.issues.map(fromIssue), ...(root ? registryErrors(root) : [])];

  // TF returned above: what is left is an SdI outcome.
  const outcome: 'RC' | 'MC' | 'NS' = errors.length > 0 ? 'NS' : (chosen?.outcome as 'RC' | 'MC' | 'NS' | undefined) ?? 'RC';
  const rejection = errors.length > 0 ? errors.slice(0, 200) : outcome === 'NS' ? chosen!.errors!.map(code => sdiError(code)) : undefined;
  const delay = chosen?.delay !== undefined ? parseDuration(chosen.delay) : ctx.sandbox.speed === 'realistic' ? await realisticDelay(submission.idempotency_key, outcome) : 0;

  const [invoiceId, attempt] = [submission.invoice_id, submission.attempt];
  const sdi_id = await sandboxSdiId(invoiceId, attempt);
  const ref: ProviderRef = { adapter: 'sandbox', file_name: submission.file_name, sdi_id };
  const outcomeAt = new Date(received.getTime() + delay);
  const receipt = buildReceipt({
    type: outcome, sdi_id, invoice_file_name: submission.file_name, hash: await sha256Hex(bytes), received_at: received, outcome_at: outcomeAt,
    ...(recipient ? { recipient_code: recipient } : {}), ...(rejection ? { errors: rejection } : {}),
  });
  const xml = await ctx.artifacts.put(encoder.encode(receipt.xml), 'application/xml');
  const events: ProviderEvent[] = [
    { type: 'outbound.state', dedupe_key: `sandbox:${sdi_id}:submitted`, adapter: 'sandbox', occurred_at: received.toISOString(), ref, state: 'submitted', provider_status: 'received' },
    {
      type: 'outbound.message', dedupe_key: `sandbox:${sdi_id}:${outcome}`, adapter: 'sandbox', occurred_at: outcomeAt.toISOString(), raw: xml, ref,
      message: {
        type: outcome, file_name: receipt.file_name, sdi_id, xml, ...(rejection ? { errors: rejection } : {}),
        ...(outcome === 'RC' ? { delivered_at: outcomeAt.toISOString() } : {}), ...(outcome === 'MC' ? { available_on: todayInRome(outcomeAt) } : {}),
      },
    },
  ];
  // SdI keeps every file it does not reject: a later file with the same keys gets 00404.
  await ctx.sandbox.registry.record({ idempotency_key: submission.idempotency_key, keys: outcome === 'NS' ? [] : keys });
  return { kind: 'accepted', ref, accepted_at: received.toISOString(), events };
}

export const sandboxProvider: InvoicingProvider<SandboxContext> = Object.freeze<InvoicingProvider<SandboxContext>>({
  id: 'sandbox',
  capabilities: SANDBOX_CAPABILITIES,
  async prepare(input, ctx) {
    assertTestMode(ctx);
    if (!ctx.file_names) throw new RangeError('The sandbox needs the test-partition file-name registry');
    const tree = rewriteDatiTrasmissione(await parseXml(input.canonical), { kind: 'neutral' });
    const bytes = encoder.encode(serializeXml(tree));
    const id = textAt(located(tree), ...TRANSMITTER)!;
    const { file_name } = await allocateFileName({ transmitter: { country: 'IT', id }, registry: ctx.file_names, random: await seededRandom(`${input.invoice_id}:${input.attempt}`) });
    return { bytes, sha256: await sha256Hex(bytes), file_name };
  },
  submit,
  // The sandbox never answers `unknown` or `duplicate`, so there is never anything to reconcile.
  async reconcile(_submission, ctx) {
    assertTestMode(ctx);
    return { found: null, confidence: 'none' };
  },
});
