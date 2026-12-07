/**
 * Feature flags from the runtime `config.json` (plan §8.0 "Feature flags"): a user-facing flow that spans several
 * PRs ships dark behind a flag, so `main` is always deployable and never shows a half-built path.
 *
 * - Every flag is registered here with its default. The default is what an absent flag means, so a new flow is
 *   off until the deployed `config.json` turns it on.
 * - Dotted names read nested objects: `onboarding.pathS` is `{"features": {"onboarding": {"pathS": true}}}`.
 * - Only a JSON boolean counts. Anything else (a string "true", a number) falls back to the default, with one
 *   console warning per flag, so a typo in a deploy profile never switches a flow on.
 */
import { getConfig } from './config';

export const FLAG_DEFAULTS = {
  /** Several companies per deployment; `false` is the single-company self-host mode (infra `multiTenant`). */
  multiTenant: true,
  /** The anonymous browser-only demo at /demo (infra `publicDemo`). */
  publicDemo: false,
  /** Onboarding Path O, sole traders and professionals in the standard regime (PR-32): an "in arrivo" card until then. */
  'onboarding.pathO': false,
  /** Onboarding Path S, companies, studi associati and entities (PR-32): an "in arrivo" card until then. */
  'onboarding.pathS': false,
  /** Onboarding Path D, developer sandboxes (PR-30): its test key needs the API keys of PR-29, so it ships dark until then. */
  'onboarding.pathD': false,
  /** The "Crea la prima fattura" action that ends onboarding: the invoice editor (PR-40) switches it on. */
  'invoices.editor': false,
} as const satisfies Record<string, boolean>;

export type FlagName = keyof typeof FLAG_DEFAULTS;

const warned = new Set<string>();

/** The value of `name` in a `features` object, or its default. Pure, for tests and for code that holds a config. */
export function readFlag(features: unknown, name: FlagName): boolean {
  const value = name.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' && !Array.isArray(node) ? (node as Record<string, unknown>)[part] : undefined), features);
  if (typeof value === 'boolean') return value;
  if (value !== undefined && !warned.has(name)) {
    warned.add(name);
    console.warn(`config.json: feature flag "${name}" is not a boolean; using its default (${String(FLAG_DEFAULTS[name])})`);
  }
  return FLAG_DEFAULTS[name];
}

/** The flag in the loaded runtime configuration (defaults before `loadConfig()` has run). */
export function flag(name: FlagName): boolean {
  return readFlag(getConfig()?.features, name);
}
