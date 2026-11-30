/** The web app's languages: Italian first, English always (ux-benchmark §7.1, principle 7). */
export const LOCALES = ['it', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'it';
export const LOCALE_STORAGE_KEY = 'openfatture.locale';

export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

export function storedLocale(): Locale | undefined {
  try { const value = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY); return isLocale(value) ? value : undefined; }
  catch { return undefined; } // Storage may be blocked; the choice then lasts for this page only.
}

export function storeLocale(locale: Locale): void {
  try { globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, locale); }
  catch { /* Optional preference storage. */ }
}

/**
 * The saved choice, else Italian: "Italian first, English always" (ux-benchmark §7.1, principle 7; plan §2.2 has the
 * dashboard send `it`). The browser's language does not choose; the switch on every screen does, and is remembered.
 */
export function detectLocale(): Locale {
  return storedLocale() ?? DEFAULT_LOCALE;
}
