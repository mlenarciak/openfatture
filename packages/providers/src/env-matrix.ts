/**
 * The environment matrix (plan §2.3, SEC-07): which transport host a (stage, mode) may reach. The worker
 * builds a provider client only after `assertEnvironment` passes, so a DEMO credential never runs in prod,
 * a production host never runs from dev, and test mode only ever reaches the in-process simulator.
 *
 * | Stage | Test mode | Live mode |
 * | --- | --- | --- |
 * | `prod` | sandbox | `manual`; direct SdI with `sdi_direct`; Aruba **production** when `arubaEnabled` |
 * | `dev` | sandbox | Aruba **DEMO** when `arubaDemo` |
 * | `ci` (scheduled contract suite) | none | Aruba **DEMO** |
 * | `selfhost` (v1) | sandbox | `manual`, `pec` |
 *
 * - The Aruba hosts are a typed table matched on the exact host name, so a swapped auth and ws pair (one
 *   third-party library ships them swapped) still lands in the right environment [R:aruba-api §3]; `assertArubaEndpoints`
 *   checks a client's pair together.
 * - A target is a plain `https://host/path` string: no credentials, no port, nothing only a lenient URL parser accepts.
 *   Build the client from `ARUBA_HOSTS`, never from the string that was checked; the core's `http` port enforces the
 *   same table on every request (PR-27).
 * - Errors name the host only, never the full target.
 */
import type { Mode } from './contract.js';

export type Stage = 'prod' | 'dev' | 'ci' | 'selfhost';
export type HostKind = 'sandbox' | 'manual' | 'pec' | 'sdi_production' | 'aruba_production' | 'aruba_demo';

/** Exact production target from the accredited SdICoop service agreement. No endpoint overrides. */
export const SDI_PRODUCTION_URL = 'https://servizi.fatturapa.it/ricevi_file';

export const ARUBA_HOSTS = Object.freeze({
  production: Object.freeze({ auth: 'auth.fatturazioneelettronica.aruba.it', ws: 'ws.fatturazioneelettronica.aruba.it' }),
  demo: Object.freeze({ auth: 'demoauth.fatturazioneelettronica.aruba.it', ws: 'demows.fatturazioneelettronica.aruba.it' }),
  source_url: 'https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html',
});

export interface EnvironmentFlags {
  readonly sdi_direct?: boolean;
  /** `arubaEnabled` (prod, owner-gated). */
  readonly aruba_enabled?: boolean;
  /** `arubaDemo` (dev only). */
  readonly aruba_demo?: boolean;
}

const MATRIX: Readonly<Record<Stage, Readonly<Record<Mode, readonly HostKind[]>>>> = Object.freeze({
  prod: Object.freeze({ test: Object.freeze(['sandbox'] as const), live: Object.freeze(['manual', 'aruba_production', 'sdi_production'] as const) }),
  dev: Object.freeze({ test: Object.freeze(['sandbox'] as const), live: Object.freeze(['aruba_demo'] as const) }),
  ci: Object.freeze({ test: Object.freeze([] as const), live: Object.freeze(['aruba_demo'] as const) }),
  selfhost: Object.freeze({ test: Object.freeze(['sandbox'] as const), live: Object.freeze(['manual', 'pec'] as const) }),
});

export type EnvironmentFailure = 'unknown_host' | 'unknown_environment' | 'not_allowed' | 'flag_off';

export class EnvironmentMatrixError extends Error {
  /** `target` is the host name (or the in-process adapter), never a full URL: it may carry credentials. */
  constructor(readonly reason: EnvironmentFailure, readonly target: string) {
    super(`Transport refused (${reason}): ${target}`);
    this.name = 'EnvironmentMatrixError';
  }
}

/** `https://`, a host name, then optionally a path, query or fragment: printable ASCII with no backslash or space. */
const PLAIN_HTTPS = /^https:\/\/[a-z0-9.-]+(?:[/?#][\x21-\x5b\x5d-\x7e]*)?$/i;
const IN_PROCESS: ReadonlySet<string> = new Set(['sandbox', 'manual', 'pec']);
const own = <T extends object>(object: T, key: string): key is Extract<keyof T, string> => Object.hasOwn(object, key);

/** The kind of a transport target: an in-process adapter name, or an Aruba URL. Anything else is refused. */
export function hostKind(target: string): HostKind {
  if (target === SDI_PRODUCTION_URL) return 'sdi_production';
  if (IN_PROCESS.has(target)) return target as HostKind;
  if (typeof target !== 'string' || !PLAIN_HTTPS.test(target)) throw new EnvironmentMatrixError('unknown_host', 'unparsed target');
  let host: string;
  try {
    host = new URL(target).hostname.toLowerCase();
  } catch {
    throw new EnvironmentMatrixError('unknown_host', 'unparsed target');
  }
  if ((Object.values(ARUBA_HOSTS.production) as string[]).includes(host)) return 'aruba_production';
  if ((Object.values(ARUBA_HOSTS.demo) as string[]).includes(host)) return 'aruba_demo';
  throw new EnvironmentMatrixError('unknown_host', host);
}

function row(stage: string, mode: string): readonly HostKind[] {
  if (!own(MATRIX, stage) || !own(MATRIX[stage as Stage], mode)) throw new EnvironmentMatrixError('unknown_environment', `${stage}/${mode}`);
  return MATRIX[stage as Stage][mode as Mode];
}

const flagOn = (flags: EnvironmentFlags | null | undefined, name: keyof EnvironmentFlags) => typeof flags === 'object' && flags !== null && own(flags, name) && flags[name] === true;

/** The host kinds a (stage, mode) may reach with these flags. */
export function allowedHosts(stage: Stage, mode: Mode, flags: EnvironmentFlags = {}): readonly HostKind[] {
  return row(stage, mode).filter(kind => (kind !== 'sdi_production' || flagOn(flags, 'sdi_direct')) && (kind !== 'aruba_production' || flagOn(flags, 'aruba_enabled')) && (kind !== 'aruba_demo' || stage !== 'dev' || flagOn(flags, 'aruba_demo')));
}

/** Throws `EnvironmentMatrixError` unless (stage, mode, host) is in the matrix; returns the host kind. */
export function assertEnvironment(input: { readonly stage: Stage; readonly mode: Mode; readonly host: string; readonly flags?: EnvironmentFlags }): HostKind {
  const allowed = row(input.stage, input.mode);
  const kind = hostKind(input.host);
  if (!allowed.includes(kind)) throw new EnvironmentMatrixError('not_allowed', `${input.stage}/${input.mode}/${kind}`);
  if (!allowedHosts(input.stage, input.mode, input.flags).includes(kind)) throw new EnvironmentMatrixError('flag_off', `${input.stage}/${input.mode}/${kind}`);
  return kind;
}

/** An Aruba client's two endpoints: each in its role (`auth`, `ws`), both of one environment, and that environment allowed. */
export function assertArubaEndpoints(input: { readonly stage: Stage; readonly mode: Mode; readonly auth: string; readonly ws: string; readonly flags?: EnvironmentFlags }): 'aruba_production' | 'aruba_demo' {
  const kind = assertEnvironment({ stage: input.stage, mode: input.mode, host: input.auth, ...(input.flags ? { flags: input.flags } : {}) });
  if (kind !== 'aruba_production' && kind !== 'aruba_demo') throw new EnvironmentMatrixError('not_allowed', kind);
  const hosts = kind === 'aruba_production' ? ARUBA_HOSTS.production : ARUBA_HOSTS.demo;
  // Both passed hostKind, so both parse.
  const authHost = new URL(input.auth).hostname.toLowerCase();
  if (authHost !== hosts.auth) throw new EnvironmentMatrixError('not_allowed', `auth role: ${authHost}`);
  const wsKind = assertEnvironment({ stage: input.stage, mode: input.mode, host: input.ws, ...(input.flags ? { flags: input.flags } : {}) });
  if (wsKind !== kind) throw new EnvironmentMatrixError('not_allowed', `ws role: ${wsKind}`);
  const wsHost = new URL(input.ws).hostname.toLowerCase();
  if (wsHost !== hosts.ws) throw new EnvironmentMatrixError('not_allowed', `ws role: ${wsHost}`);
  return kind;
}
