/**
 * The environment matrix (plan §2.3, SEC-07): which transport host a (stage, mode) may reach. The worker
 * builds a provider client only after `assertEnvironment` passes, so a DEMO credential never runs in prod,
 * a production host never runs from dev, and test mode only ever reaches the in-process simulator.
 *
 * | Stage | Test mode | Live mode |
 * | --- | --- | --- |
 * | `prod` | sandbox | `manual`; Aruba **production** when `arubaEnabled` |
 * | `dev` | sandbox | Aruba **DEMO** when `arubaDemo` |
 * | `ci` (scheduled contract suite) | none | Aruba **DEMO** |
 * | `selfhost` (v1) | sandbox | `manual`, `pec` |
 *
 * The Aruba hosts are a typed table checked against the URL's host name, so a swapped auth and ws pair (one
 * third-party library ships them swapped) still lands in the right environment [R:aruba-api §3].
 */
import type { Mode } from './contract.js';

export type Stage = 'prod' | 'dev' | 'ci' | 'selfhost';
export type HostKind = 'sandbox' | 'manual' | 'pec' | 'aruba_production' | 'aruba_demo';

export const ARUBA_HOSTS = Object.freeze({
  production: Object.freeze({ auth: 'auth.fatturazioneelettronica.aruba.it', ws: 'ws.fatturazioneelettronica.aruba.it' }),
  demo: Object.freeze({ auth: 'demoauth.fatturazioneelettronica.aruba.it', ws: 'demows.fatturazioneelettronica.aruba.it' }),
  source_url: 'https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html',
});

export interface EnvironmentFlags {
  /** `arubaEnabled` (prod, owner-gated). */
  readonly aruba_enabled?: boolean;
  /** `arubaDemo` (dev only). */
  readonly aruba_demo?: boolean;
}

const MATRIX: Readonly<Record<Stage, Readonly<Record<Mode, readonly HostKind[]>>>> = Object.freeze({
  prod: { test: ['sandbox'], live: ['manual', 'aruba_production'] },
  dev: { test: ['sandbox'], live: ['aruba_demo'] },
  ci: { test: [], live: ['aruba_demo'] },
  selfhost: { test: ['sandbox'], live: ['manual', 'pec'] },
});

/** The kind of a transport target: an in-process adapter name, or an Aruba URL. Anything else is refused. */
export function hostKind(target: string): HostKind {
  if (target === 'sandbox' || target === 'manual' || target === 'pec') return target;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new EnvironmentMatrixError('unknown_host', target);
  }
  const host = url.hostname.toLowerCase();
  const https = url.protocol === 'https:' && url.port === '';
  if (https && (Object.values(ARUBA_HOSTS.production) as string[]).includes(host)) return 'aruba_production';
  if (https && (Object.values(ARUBA_HOSTS.demo) as string[]).includes(host)) return 'aruba_demo';
  throw new EnvironmentMatrixError('unknown_host', target);
}

export type EnvironmentFailure = 'unknown_host' | 'not_allowed' | 'flag_off';

export class EnvironmentMatrixError extends Error {
  constructor(readonly reason: EnvironmentFailure, readonly target: string) {
    super(`Transport refused (${reason}): ${target}`);
    this.name = 'EnvironmentMatrixError';
  }
}

/** The host kinds a (stage, mode) may reach with these flags. */
export function allowedHosts(stage: Stage, mode: Mode, flags: EnvironmentFlags = {}): readonly HostKind[] {
  return MATRIX[stage][mode].filter(kind => (kind !== 'aruba_production' || flags.aruba_enabled === true) && (kind !== 'aruba_demo' || stage !== 'dev' || flags.aruba_demo === true));
}

/** Throws `EnvironmentMatrixError` unless (stage, mode, host) is in the matrix; returns the host kind. */
export function assertEnvironment(input: { readonly stage: Stage; readonly mode: Mode; readonly host: string; readonly flags?: EnvironmentFlags }): HostKind {
  const kind = hostKind(input.host);
  if (!MATRIX[input.stage][input.mode].includes(kind)) throw new EnvironmentMatrixError('not_allowed', `${input.stage}/${input.mode}/${kind}`);
  if (!allowedHosts(input.stage, input.mode, input.flags).includes(kind)) throw new EnvironmentMatrixError('flag_off', `${input.stage}/${input.mode}/${kind}`);
  return kind;
}
