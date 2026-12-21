/** The only `/v1` version (openapi.v1.yaml `info.version`); pinned so a new default never changes a response. */
export const API_VERSION = '2026-12-01';

/** The runtime configuration, fetched from `/config.json` at start-up by `loadConfig()` (auth.ts). */
export interface RuntimeConfig {
  apiBaseUrl: string;
  /** The public `/v1` API (`https://api.openfatture.com/v1` when deployed with the domain): the session token handler, then the screens as they move to `/v1`. */
  apiV1BaseUrl?: string;
  /** Exact origin of the private, short-lived review inbox. Omitted while document collection is disabled. */
  reviewUploadOrigin?: string;
  /** Feature flags, read through `flag()` (flags.ts), never directly. */
  features?: Record<string, unknown>;
  /**
   * `signUpEndpoint`: the user pool's public API (`https://cognito-idp.<region>.amazonaws.com/`) where the sign-up page
   * calls `SignUp` with the invite code (PR-30); absent where the stage has no invite-gated pool, and then /signup says so.
   */
  auth: { mode: 'demo' | 'cognito'; domain: string; clientId: string; redirectUri: string; logoutUri: string; signUpEndpoint?: string };
}

let config: RuntimeConfig | undefined;
/** The loaded configuration. Undefined before `loadConfig()` resolves, although the type says otherwise for brevity. */
export const getConfig = () => config as RuntimeConfig;
export function setConfig(next: RuntimeConfig) { config = next; }
