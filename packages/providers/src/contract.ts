/**
 * The provider SPI (plan §4.2.1, after [R:aruba-api §16.2]): what every transmission adapter (`sandbox`,
 * `manual`, `aruba`, `pec`) implements, and what the core gives it.
 *
 * - **The core owns state.** Adapters are stateless translators: the token cache, the rate budget, secrets,
 *   artifacts, the clock and HTTP come in through `ProviderContext`. The attempt record (`attempts.ts`)
 *   and the budget (`budget.ts`) live in the core.
 * - **Canonical input is validated FatturaPA XML.** `prepare()` rewrites only `DatiTrasmissione` and returns
 *   the prepared bytes; the core stores them as the attempt's `prepared` artifact **before** `submit()`.
 * - `submit()` answers `accepted`, `validated` (dry run), `duplicate`, `rejected`, `deferred` or `unknown`.
 *   `unknown` and `duplicate` force `reconcile()` before anything else; after one failed reconcile the
 *   attempt waits for an operator (§3.8, SEC-06). The idempotency key is `invoiceId:attempt`, never random.
 * - Push, poll and the sandbox converge to `ProviderEvent`s with stable dedupe keys; the raw payload is an
 *   artifact stored before processing. An event's `occurred_at` may lie ahead of the (sandbox) clock: the
 *   core applies it only once the clock reaches it.
 * - Capabilities are declared, never probed, including the **latency allowance** (FISC-10), which must
 *   match the rule pack (`assertLatencyAllowance`).
 * - `ArchivePort` is separate, because Aruba's conservation is bound to its contract.
 */
import type { AdapterId, BilingualText, CivilDate, RulePack } from '@openfatture/domain';
import type { FileNameRegistry, XsdVersion } from '@openfatture/fatturapa';
import type { BucketName, BucketSpec } from './budget.js';
import type { HostKind } from './env-matrix.js';

export type Mode = 'test' | 'live';
export type ProviderId = AdapterId;

/** A stored, immutable byte string (prepared file, receipt, raw callback). Adapters never hold the bytes. */
export interface ArtifactRef {
  readonly key: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly content_type: string;
}

export interface ArtifactStore {
  put(data: Uint8Array, contentType: string): Promise<ArtifactRef>;
  get(ref: ArtifactRef): Promise<Uint8Array>;
}

/** The provider's handle of an outbound file: Aruba's `uploadFileName`, the IdSdI once known. */
export interface ProviderRef {
  readonly adapter: ProviderId;
  readonly file_name?: string;
  readonly provider_document_id?: string;
  readonly sdi_id?: string;
}

export interface ProviderCapabilities {
  readonly signing: 'provider' | 'client' | 'none';
  /** `client`: the core allocates the name (`allocateFileName`); `provider`: the provider assigns it. */
  readonly file_name_authority: 'provider' | 'client';
  readonly lotto: boolean;
  readonly dry_run: boolean;
  readonly duplicate_guard: 'provider_content_hash' | 'none';
  /** The XSD versions the adapter emits (Aruba stays on 1.2.3 until it confirms 1.2.4). */
  readonly schema_versions: readonly XsdVersion[];
  readonly receive: { readonly routing: 'by_recipient_vat' | 'by_channel' | 'none'; readonly delivery: readonly ('push' | 'poll')[] };
  readonly limits: { readonly max_file_bytes: number; readonly buckets: readonly BucketSpec[] };
  /** Days a file may take to reach SdI through this adapter (FISC-10); equal to the rule pack's `adapter_allowance_days`. */
  readonly latency_allowance_days: number;
}

export type SdiMessageType = 'RC' | 'NS' | 'MC' | 'NE' | 'DT' | 'AT' | 'MT';

/**
 * One `Errore` of a rejection, kept structured so the API can build problem details in either language
 * (`errors[{pointer, code, detail, sdi_code, fatturapa_path, hint}]`). A receipt's `Descrizione` joins `description`,
 * `detail.it` and `fatturapa_path`; its `Suggerimento` is `hint.it`.
 */
export interface SdiError {
  readonly code: string;
  /** SdI's own description, in Italian (`@openfatture/fatturapa` `sdi-codes.ts`). */
  readonly description: string;
  /** What the code means, in plain language, in IT and EN (`sdiErrorCode(code).summary`). */
  readonly summary: BilingualText;
  /** What exactly failed, when the validator knows (never a value of the file). */
  readonly detail?: BilingualText;
  readonly fatturapa_path?: string;
  /** The JSON pointer of the invoice field, when the adapter knows it; otherwise the core maps `fatturapa_path` through the render's pointers. */
  readonly pointer?: string;
  readonly hint: BilingualText;
  /**
   * Who produced the error: SdI's checks (`validator`, `registry`), or a simulated outcome the sandbox was asked for
   * (`test_scenario`, `recipient_code`), where the file itself may be correct.
   */
  readonly origin: 'validator' | 'registry' | 'test_scenario' | 'recipient_code';
}

export interface SdiMessage {
  readonly type: SdiMessageType;
  readonly file_name: string;
  readonly sdi_id: string;
  readonly xml: ArtifactRef;
  /** The receipt's `Hash`: SHA-256 (hex) of the invoice file SdI received; the core checks it against `prepared` (§3.7). */
  readonly hash?: string;
  readonly errors?: readonly SdiError[];
  /** RC: DataOraConsegna. */
  readonly delivered_at?: string;
  /** B2B MC: DataMessaADisposizione (a date), the day the invoice is in the recipient's AdE area (`sdi.available_at`). */
  readonly available_at?: CivilDate;
}

/** The state of an outbound file as the provider reports it. */
export type OutboundState = 'accepted' | 'submitted' | 'transmission_failed';

interface EventBase {
  /** Stable across push, poll and replays: the core drops a second event with the same key. */
  readonly dedupe_key: string;
  readonly adapter: ProviderId;
  /** When the event happens; may be ahead of the clock (sandbox delays): apply it only then. */
  readonly occurred_at: string;
  readonly raw?: ArtifactRef;
}
export type ProviderEvent = EventBase & (
  | { readonly type: 'outbound.state'; readonly ref: ProviderRef; readonly state: OutboundState; readonly provider_status: string }
  | { readonly type: 'outbound.message'; readonly ref: ProviderRef; readonly message: SdiMessage }
);

export interface ProviderIssue {
  readonly code: string;
  readonly message: BilingualText;
  readonly source: 'provider' | 'sdi' | 'xsd';
}

export type DeferReason = 'rate_limited' | 'quota_exhausted' | 'provider_unavailable' | 'auth_unavailable' | 'storage_full' | 'binding_inactive';
export type UnknownReason = 'timeout' | 'connection_reset' | 'malformed_response' | 'generic_provider_error';

export type SubmitOutcome =
  /** The provider has the file. `events` are what it already knows (a synchronous IdSdI, the sandbox's notifications). */
  | { readonly kind: 'accepted'; readonly ref: ProviderRef; readonly accepted_at: string; readonly events?: readonly ProviderEvent[] }
  /** A dry run: nothing was sent. */
  | { readonly kind: 'validated'; readonly issues: readonly ProviderIssue[] }
  /** The provider already holds these bytes (Aruba 0034): reconcile to find the earlier upload. */
  | { readonly kind: 'duplicate'; readonly existing?: ProviderRef }
  /** Refused by the provider before SdI (plan §4.2.1 names it `rejected`; not an SdI NS), definitely not sent: the attempt fails (`transmission_failed`). */
  | { readonly kind: 'rejected'; readonly issues: readonly ProviderIssue[] }
  /** Definitely not sent: queue the same attempt again (after `retry_after_ms` when given). */
  | { readonly kind: 'deferred'; readonly reason: DeferReason; readonly retry_after_ms?: number }
  /** May have been sent: reconcile before anything else; never resubmit blindly. */
  | { readonly kind: 'unknown'; readonly reason: UnknownReason };

/** The per-send simulation of the sandbox (`POST …/send {test_scenario}`), refused in live (`sandbox/scenario.ts`). */
export interface TestScenario {
  readonly outcome: 'RC' | 'MC' | 'NS' | 'TF';
  /** NS only: official SdI error codes. */
  readonly errors?: readonly string[];
  /** ISO 8601 duration on the sandbox clock, from reception to the outcome. */
  readonly delay?: string;
}

export interface PrepareInput {
  readonly invoice_id: string;
  readonly attempt: number;
  /** The canonical, validated FatturaPA render. */
  readonly canonical: Uint8Array;
}

export interface PreparedFile {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  /** Set when the adapter's `file_name_authority` is `client`. */
  readonly file_name?: string;
}

export interface Submission {
  readonly invoice_id: string;
  readonly attempt: number;
  readonly idempotency_key: string;
  readonly prepared: ArtifactRef;
  readonly file_name?: string;
}

export interface SubmitOptions {
  readonly dry_run?: boolean;
  readonly test_scenario?: TestScenario;
}

export interface ReconcileResult {
  readonly found: ProviderRef | null;
  readonly confidence: 'certain' | 'probable' | 'none';
}

export interface HttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array | string;
  readonly bucket: BucketName;
  readonly timeout_ms: number;
}
export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** What the core injects. Network ports are optional: only network adapters (Aruba, PEC) receive them. */
export interface ProviderContext {
  readonly mode: Mode;
  readonly clock: () => Date;
  readonly artifacts: ArtifactStore;
  /** Client-named live adapters (`manual`): the global `FNAME#` guard. The sandbox takes none: it never writes a guard. */
  readonly file_names?: FileNameRegistry;
  readonly http?: (request: HttpRequest) => Promise<HttpResponse>;
  /** Single-flight token cache shared by workers. */
  readonly tokens?: { get(key: string, mint: () => Promise<{ value: string; expires_at: number }>): Promise<string>; invalidate(key: string): Promise<void> };
  /** Audited secret reads; adapters never log values. */
  readonly secrets?: { read(name: string): Promise<string> };
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface InvoicingProvider<Context extends ProviderContext = ProviderContext> {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  /** Rewrites only `DatiTrasmissione` of the canonical XML; for client-named adapters, allocates the file name. */
  prepare(input: PrepareInput, ctx: Context): Promise<PreparedFile>;
  submit(submission: Submission, options: SubmitOptions, ctx: Context): Promise<SubmitOutcome>;
  /** After `unknown` or `duplicate`: did the file reach the provider? Never resubmits. */
  reconcile(submission: Submission, ctx: Context): Promise<ReconcileResult>;
  /** The events of an outbound file since the last poll (status and SdI messages). */
  poll?(ref: ProviderRef, ctx: Context): Promise<readonly ProviderEvent[]>;
}

/** Legal archiving, separate from transmission (§4.2.1). */
export interface ArchivePort {
  deposit(item: { readonly company: string; readonly kind: 'invoice_out' | 'invoice_in' | 'sdi_message'; readonly artifact: ArtifactRef; readonly fiscal_year: number }): Promise<{ readonly archive_id: string }>;
  status(archiveId: string): Promise<'deposited' | 'preserved' | 'error'>;
}

/** The submit idempotency key: one per attempt, the same on every retry of that attempt. */
export function idempotencyKey(invoiceId: string, attempt: number): string {
  if (!invoiceId || !Number.isInteger(attempt) || attempt < 1) throw new RangeError('An attempt is numbered from 1 and belongs to an invoice');
  return `${invoiceId}:${attempt}`;
}

export class SubmitOptionsError extends Error {
  constructor(readonly reason: 'test_scenario.not_allowed_in_live' | 'dry_run.not_allowed') {
    super(`Submit option refused: ${reason}`);
    this.name = 'SubmitOptionsError';
  }
}

/**
 * The worker calls this before every `submit()`: a `test_scenario` only in test mode (API-07), and dry runs against
 * Aruba DEMO only. No synthetic upload ever goes to production Aruba, with or without `dryRun` (§2.3, SEC-07).
 */
export function assertSubmitOptions(mode: Mode, host: HostKind, options: SubmitOptions): void {
  if (options.test_scenario !== undefined && mode !== 'test') throw new SubmitOptionsError('test_scenario.not_allowed_in_live');
  if (options.dry_run && host === 'aruba_production') throw new SubmitOptionsError('dry_run.not_allowed');
}

/** Refuses a provider whose declared latency allowance differs from the rule pack the deadlines use (FISC-10). */
export function assertLatencyAllowance(provider: Pick<InvoicingProvider, 'id' | 'capabilities'>, rules: RulePack): void {
  const expected = rules.adapter_allowance_days.value[provider.id];
  if (provider.capabilities.latency_allowance_days !== expected) {
    throw new RangeError(`${provider.id} declares a latency allowance of ${provider.capabilities.latency_allowance_days} days; ${rules.version} says ${expected}`);
  }
}
