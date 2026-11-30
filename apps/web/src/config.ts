/** The runtime configuration, fetched from `/config.json` at start-up by `loadConfig()` (auth.ts). */
export interface RuntimeConfig {
  apiBaseUrl: string;
  /** The public `/v1` API (`https://api.openfatture.com/v1` when deployed with the domain); used once the app moves to `/v1`. */
  apiV1BaseUrl?: string;
  /** Feature flags, read through `flag()` (flags.ts), never directly. */
  features?: Record<string, unknown>;
  auth: { mode: 'demo' | 'cognito'; domain: string; clientId: string; redirectUri: string; logoutUri: string };
}

let config: RuntimeConfig | undefined;
/** The loaded configuration. Undefined before `loadConfig()` resolves, although the type says otherwise for brevity. */
export const getConfig = () => config as RuntimeConfig;
export function setConfig(next: RuntimeConfig) { config = next; }
