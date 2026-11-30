/** The web app's languages: Italian first, English always (ux-benchmark §7.1, principle 7). */
export const LOCALES = ['it', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'it';
export const LOCALE_STORAGE_KEY = 'openfatture.locale';

export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/** The first `it` or `en` among the browser's preferred languages (`en-US` → `en`), else Italian. */
export function negotiateLocale(preferred: readonly string[] | undefined): Locale {
  for (const tag of preferred ?? []) {
    const base = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}

export function storedLocale(): Locale | undefined {
  try { const value = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY); return isLocale(value) ? value : undefined; }
  catch { return undefined; } // Storage may be blocked; the choice then lasts for this page only.
}

export function storeLocale(locale: Locale): void {
  try { globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, locale); }
  catch { /* Optional preference storage. */ }
}

/** The saved choice, else the browser's preference, else Italian. */
export function detectLocale(): Locale {
  const navigatorLanguages = typeof navigator === 'undefined' ? undefined : navigator.languages?.length ? navigator.languages : [navigator.language];
  return storedLocale() ?? negotiateLocale(navigatorLanguages);
}
